// @vitest-environment jsdom
import type { CurrentIssueContext } from "@forge/api-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import { workspaceSummariesResult } from "../../../../../Lib/Testing/Testing";
import { useChunkPlans } from "../../ChunkPlansData/ChunkPlansData";
import { refreshCurrentIssue, useCurrentIssue, useSelectCurrentIssue } from "../../CurrentIssueData/CurrentIssueData";
import { useIssueDocuments } from "../../IssueDocumentsData/IssueDocumentsData";
import {
	bumpSummaryEpoch,
	refreshWorkspaceSummaries,
	syncCurrentIssueSummary,
	useWorkspaceSummaries,
} from "../WorkspaceSummariesData";

const suite = createTestSuiteLifecycle({ beforeCancel: [() => cleanup()], runCleanup: (finish) => act(finish) });
const url = "http://localhost/api/workspaces/summaries";
const issueUrl = "http://localhost/api/issues/current";
const selected = { status: "selected", issue: { id: "42", forgeDirectory: "plans/42" }, stale: false } as const;
const none = { status: "none", issue: null, stale: false } as const;
function summary(currentIssue: CurrentIssueContext) {
	return Response.json(workspaceSummariesResult(currentIssue));
}
function setup() {
	const client = suite.createQueryClient();
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	return {
		client,
		wrapper,
		refresh: (refresh = false) => act(async () => refreshWorkspaceSummaries(client, { refresh })),
	};
}

it("uses TanStack's visible interval, not a sticky forced refresh, and stops on unmount", async () => {
	const { client, wrapper, refresh } = setup();
	const searches: string[] = [];
	const network = suite.createHttpScenario(
		http.get(url, ({ request }) => {
			const search = new URL(request.url).search;
			searches.push(search);
			return search ? new Response(null, { status: 503 }) : summary(none);
		}),
	);
	await refresh(true);
	expect(searches).toEqual([]);
	const visibility = vi.spyOn(document, "visibilityState", "get");
	function visible(value: boolean) {
		visibility.mockReturnValue(value ? "visible" : "hidden");
		document.dispatchEvent(new Event("visibilitychange"));
	}
	// Fake only QueryObserver's interval, leaving MSW and React scheduling real.
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	try {
		const reader = renderHook(() => ({ ...useWorkspaceSummaries() }), { wrapper });
		await vi.waitFor(() => expect(reader.result.current.isSuccess).toBe(true));
		await refresh(true);
		await vi.waitFor(() => expect(reader.result.current.isRefetchError).toBe(true));
		visible(false);
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(searches).toEqual(["", "?refresh=1"]);
		visible(true);
		await act(() => vi.advanceTimersByTimeAsync(30_000));
		await vi.waitFor(() => expect(reader.result.current.isSuccess).toBe(true));
		const delayed = network.deferResponse();
		network.use(http.get(url, ({ request }) => delayed.handle(request)));
		await act(() => vi.advanceTimersByTimeAsync(30_000));
		await vi.waitFor(() => expect(delayed.request).toBeDefined());
		act(() => syncCurrentIssueSummary(client, selected));
		await vi.waitFor(() => expect(reader.result.current.data?.current.currentIssue).toEqual(selected));
		expect(reader.result.current.data?.current.outgoingCommits.max).toBe(0);
		reader.unmount();
		network.use(
			http.get(url, () => {
				searches.push("unexpected");
				return summary(none);
			}),
		);
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(searches).toEqual(["", "?refresh=1", ""]);
	} finally {
		vi.useRealTimers();
		visibility.mockRestore();
		document.dispatchEvent(new Event("visibilitychange"));
	}
});

it("leaves initial reads, local mutations and later mutation epochs in control", async () => {
	const { client, wrapper, refresh } = setup();
	const network = suite.createHttpScenario(http.get(url, () => summary(selected)));
	const initial = network.deferResponse();
	const save = network.deferResponse();
	network.use(
		http.get(issueUrl, ({ request }) => initial.handle(request)),
		http.put(issueUrl, ({ request }) => save.handle(request)),
	);
	const summaries = renderHook(useWorkspaceSummaries, { wrapper });
	await waitFor(() => expect(summaries.result.current.data).toBeDefined());
	const header = renderHook(useCurrentIssue, { wrapper });
	await waitFor(() => expect(initial.request).toBeDefined());
	await refresh();
	expect(header.result.current.data).toBeUndefined();
	await act(async () => initial.release(Response.json(none)));
	await waitFor(() => expect(header.result.current.data).toEqual(none));
	const mutation = renderHook(useSelectCurrentIssue, { wrapper });
	act(() => mutation.result.current.mutate({ forgeDirectory: "plans/43" }));
	await waitFor(() => expect(save.request).toBeDefined());
	await refresh();
	expect(header.result.current.data).toEqual(none);
	await act(async () => save.release(new Response(null, { status: 400 })));
	await waitFor(() => expect(mutation.result.current.isError).toBe(true));
	const late = network.deferResponse();
	network.use(http.get(url, ({ request }) => late.handle(request)));
	const pending = refreshWorkspaceSummaries(client, { refresh: false });
	await waitFor(() => expect(late.request).toBeDefined());
	bumpSummaryEpoch(client);
	await act(async () => {
		late.release(summary(selected));
		await pending;
	});
	expect(header.result.current.data).toEqual(none);
});

it("recovers a dataless header, respects unchanged warnings and reconciles active and inactive issue reads", async () => {
	const { client, wrapper, refresh } = setup();
	let next: CurrentIssueContext = selected;
	let documentReads = 0;
	let catalogReads = 0;
	const network = suite.createHttpScenario(
		http.get(issueUrl, () => new Response(null, { status: 503 })),
		http.get(url, () => summary(next)),
		http.get(`${issueUrl}/chunk-plans`, () => {
			catalogReads++;
			return Response.json({
				...next,
				status: next.issue ? "available" : next.status,
				entries: [],
				defaultPlanPath: null,
			});
		}),
		http.get(`${issueUrl}/documents`, () => {
			documentReads++;
			return Response.json({ ...next, status: next.issue ? "unlistable" : next.status, documents: null });
		}),
	);
	const header = renderHook(useCurrentIssue, { wrapper });
	await waitFor(() => expect(header.result.current.isError).toBe(true));
	renderHook(useWorkspaceSummaries, { wrapper });
	const plans = renderHook(() => ({ ...useChunkPlans().catalog }), { wrapper });
	const docs = renderHook(useIssueDocuments, { wrapper });
	await waitFor(() => {
		expect(header.result.current.data).toEqual(selected);
		expect(plans.result.current.data?.issue).toEqual(selected.issue);
		expect(docs.result.current.data?.issue).toEqual(selected.issue);
	});
	await act(async () => refreshCurrentIssue(client, true));
	const reads = catalogReads;
	await refresh();
	await waitFor(() => expect(header.result.current.reloadFailed).toBe(true));
	expect(catalogReads).toBe(reads);
	next = { ...selected, stale: true };
	await refresh();
	await waitFor(() => expect(docs.result.current.data?.stale).toBe(true));
	expect(header.result.current.reloadFailed).toBe(true);
	next = { ...selected, stale: true, issue: { ...selected.issue, id: null } };
	await refresh();
	await waitFor(() => expect(plans.result.current.data?.issue?.id).toBeNull());
	const blocked = network.deferResponse();
	network.use(http.get(`${issueUrl}/documents`, ({ request }) => blocked.handle(request), { once: true }));
	next = none;
	await refresh();
	await waitFor(() => {
		expect(blocked.request).toBeDefined();
		expect(docs.result.current.data).toBeUndefined();
		expect(plans.result.current.data?.status).toBe("none");
		expect(header.result.current.reloadFailed).toBe(false);
	});
	await act(async () => blocked.release(Response.json({ ...none, documents: null })));
	await waitFor(() => expect(docs.result.current.data?.status).toBe("none"));
	docs.unmount();
	const before = documentReads;
	next = { status: "unavailable", issue: null, stale: true };
	await refresh();
	await waitFor(() => expect(plans.result.current.data?.status).toBe("unavailable"));
	next = selected;
	await refresh();
	await waitFor(() => expect(plans.result.current.data?.issue).toEqual(selected.issue));
	expect(documentReads).toBe(before);
	const reopened = renderHook(useIssueDocuments, { wrapper });
	expect(reopened.result.current.data).toBeUndefined();
	await waitFor(() => expect(reopened.result.current.data?.issue).toEqual(selected.issue));
});
