// @vitest-environment jsdom
import type { ChunkPlanCatalog, ConfigurationReload, ServerHubSelection } from "@forge/api-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import {
	configurationReloadResult,
	crossWorkspaceAgentsResult,
	emptyWorkspaceSummariesHandler,
	workspaceAgentsResult,
	workspaceSummariesResult,
} from "../../../../../Lib/Testing/Testing";
import { ForgeTheme } from "../../../../ForgeTheme/ForgeTheme";
import { WorkspaceSidebar } from "../../../Components/WorkspaceSidebar/WorkspaceSidebar";
import { useChunkPlans } from "../../ChunkPlansData/ChunkPlansData";
import { useCurrentIssue } from "../../CurrentIssueData/CurrentIssueData";
import { useIssueDocuments } from "../../IssueDocumentsData/IssueDocumentsData";
import { useWorkspaceSummaries } from "../../WorkspaceSummariesData/WorkspaceSummariesData";
import { useLocalConfigurationActions } from "../LocalConfigurationData";

const suite = createTestSuiteLifecycle({
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});

it("preserves partial reload outcomes and reconciles readers even after the operation consumer unmounts", async () => {
	const client = suite.createQueryClient();
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	let directory = "plans/42-Initial";
	const partial = configurationReloadResult({
		serverHubUrl: {
			status: "rejected",
			source: { scope: "user", path: "/fixture/config.yaml", provenance: "file" },
			retainedPriorValue: true,
			diagnostic: "Invalid hub URL",
		},
	});
	let documentReads = 0;
	const network = suite.createHttpScenario(
		http.get("http://localhost/api/issues/current/documents", () => {
			documentReads++;
			return Response.json({
				status: "unlistable",
				issue: { id: null, forgeDirectory: directory },
				stale: false,
				documents: null,
			});
		}),
		http.get("http://localhost/api/issues/current/chunk-plans", () => Response.json(catalog(directory))),
		http.get("http://localhost/api/issues/current", () =>
			Response.json({
				status: "selected",
				issue: { id: null, forgeDirectory: directory },
				stale: false,
			}),
		),
		http.post("http://localhost/api/configuration/reload", async ({ request }) => {
			expect(await request.json()).toEqual({});
			directory = "plans/43-AcceptedDespiteHubRejection";
			return Response.json(partial);
		}),
	);
	const initial = renderHook(useIssueDocuments, { wrapper });
	await waitFor(() => expect(initial.result.current.data?.issue?.forgeDirectory).toBe(directory));
	initial.unmount();
	const reader = renderHook(() => useCurrentIssue(), { wrapper });
	const plans = renderHook(() => useCatalogReader(), { wrapper });
	const operation = renderHook(useLocalConfigurationActions, { wrapper });
	await waitFor(() => expect(reader.result.current.data?.issue?.forgeDirectory).toBe(directory));
	await waitFor(() => expect(plans.result.current.catalog.data?.issue?.forgeDirectory).toBe(directory));
	await act(async () => {
		const result = await operation.result.current.reload();
		expect(result).toEqual(partial);
	});
	await waitFor(() => {
		expect(reader.result.current.data?.issue?.forgeDirectory).toBe("plans/43-AcceptedDespiteHubRejection");
		expect(plans.result.current.catalog.data?.issue?.forgeDirectory).toBe("plans/43-AcceptedDespiteHubRejection");
	});

	expect(documentReads).toBe(1);
	const documents = renderHook(useIssueDocuments, { wrapper });
	await waitFor(() => expect(documents.result.current.data?.issue?.forgeDirectory).toBe(directory));
	const pending = network.deferResponse();
	network.use(http.post("http://localhost/api/configuration/reload", ({ request }) => pending.handle(request)));
	let completion: Promise<ConfigurationReload> | undefined;
	await act(async () => {
		completion = operation.result.current.reload();
		expect(operation.result.current.selectIssue("plans/45-Conflict")).toBeUndefined();
		expect(operation.result.current.reload()).toBeUndefined();
	});
	await waitFor(() => expect(pending.request).toBeDefined());
	operation.unmount();
	directory = "plans/44-CompletedAfterUnmount";
	const accepted = configurationReloadResult();
	await act(async () => {
		pending.release(Response.json(accepted));
		expect(await completion).toEqual(accepted);
	});
	await waitFor(() => {
		expect(documents.result.current.data?.issue?.forgeDirectory).toBe(directory);
		expect(reader.result.current.data?.issue?.forgeDirectory).toBe(directory);
		expect(plans.result.current.catalog.data?.issue?.forgeDirectory).toBe(directory);
	});
});

function useCatalogReader() {
	const reader = useChunkPlans();
	return { ...reader, catalog: { ...reader.catalog } };
}

function catalog(directory: string): ChunkPlanCatalog {
	const planPath = `${directory}/10-Plan/ChunkPlan.md`;
	return {
		status: "available",
		issue: { id: null, forgeDirectory: directory },
		stale: false,
		entries: [{ planPath, name: "Plan", chunkNumber: "10" }],
		defaultPlanPath: planPath,
	};
}

it("reconciles catalog after reload transport rejection and retains useful rows as stale when follow-up fails", async () => {
	const client = suite.createQueryClient();
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	let catalogCalls = 0;
	const network = suite.createHttpScenario(
		http.get("http://localhost/api/issues/current/chunk-plans", () => {
			catalogCalls++;
			return Response.json(catalog("plans/42-Retained"));
		}),
		http.post("http://localhost/api/configuration/reload", () => new Response(null, { status: 503 })),
	);
	const reader = renderHook(() => useCatalogReader(), { wrapper });
	const operation = renderHook(useLocalConfigurationActions, { wrapper });
	await waitFor(() => expect(reader.result.current.catalog.isSuccess).toBe(true));
	await act(async () => {
		await expect(operation.result.current.reload()).rejects.toThrow("Configuration reload failed");
	});
	expect(catalogCalls).toBe(2);
	await waitFor(() => expect(reader.result.current.catalog.data?.stale).toBe(true));
	expect(reader.result.current.catalog.data?.defaultPlanPath).toBe("plans/42-Retained/10-Plan/ChunkPlan.md");
	network.use(
		http.post("http://localhost/api/configuration/reload", () => Response.json(configurationReloadResult())),
		http.get("http://localhost/api/issues/current/chunk-plans", () => new Response(null, { status: 503 })),
	);
	await act(async () => {
		await expect(operation.result.current.reload()).resolves.toEqual(configurationReloadResult());
	});
	await waitFor(() => expect(reader.result.current.catalog.isError).toBe(true));
	expect(reader.result.current.catalog.data?.stale).toBe(true);
	expect(reader.result.current.catalog.data?.entries).toEqual(catalog("plans/42-Retained").entries);
	network.use(
		http.get("http://localhost/api/issues/current/chunk-plans", () => Response.json(catalog("plans/43-Recovered"))),
	);
	await act(async () => {
		await reader.result.current.refresh();
	});
	await waitFor(() => expect(reader.result.current.catalog.isSuccess).toBe(true));
	expect(reader.result.current.catalog.data?.stale).toBe(false);
	expect(reader.result.current.catalog.data?.issue?.forgeDirectory).toBe("plans/43-Recovered");
});

const summariesUrl = "http://localhost/api/workspaces/summaries";

it.each([200, 503])("forces summaries without waiting for peers after reload returns %i", async (status) => {
	const client = suite.createQueryClient();
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const network = suite.createHttpScenario(
		emptyWorkspaceSummariesHandler(),
		http.post("http://localhost/api/configuration/reload", () =>
			Response.json(configurationReloadResult(), { status }),
		),
	);
	const summary = renderHook(() => useWorkspaceSummaries().data, { wrapper });
	const operation = renderHook(useLocalConfigurationActions, { wrapper });
	await waitFor(() => expect(summary.result.current).toEqual(workspaceSummariesResult()));
	const pending = network.deferResponse();
	network.use(http.get(summariesUrl, ({ request }) => pending.handle(request)));
	await act(async () => {
		const reload = operation.result.current.reload();
		if (status === 200) await expect(reload).resolves.toEqual(configurationReloadResult());
		else await expect(reload).rejects.toThrow("Configuration reload failed");
	});
	await waitFor(() => expect(pending.request?.url).toBe(`${summariesUrl}?refresh=1`));
	expect(pending.state).toBe("pending");
	expect(client.isMutating()).toBe(0);
	const refreshed = workspaceSummariesResult({ status: "unavailable", issue: null, stale: true });
	await act(async () => pending.release(Response.json(refreshed)));
	await waitFor(() => expect(summary.result.current).toEqual(refreshed));
});

it("syncs and rereads summaries only after a confirmed save, even after the selector unmounts", async () => {
	const client = suite.createQueryClient();
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const network = suite.createHttpScenario(emptyWorkspaceSummariesHandler());
	const summary = renderHook(() => ({ ...useWorkspaceSummaries() }), { wrapper });
	const operation = renderHook(useLocalConfigurationActions, { wrapper });
	await waitFor(() => expect(summary.result.current.data).toEqual(workspaceSummariesResult()));
	network.use(http.get(summariesUrl, () => new Response(null, { status: 503 })));
	await act(async () => {
		await summary.result.current.refetch();
	});
	await waitFor(() => expect(summary.result.current.isRefetchError).toBe(true));
	const issueUrl = "http://localhost/api/issues/current";
	const forgeDirectory = "plans/43-Saved";
	const saved = { status: "selected" as const, issue: { id: "43", forgeDirectory }, stale: false };
	const refresh = network.deferResponse();
	network.use(http.get(summariesUrl, ({ request }) => refresh.handle(request)));
	for (const [status, outcome] of [
		[400, "rejected"],
		[503, "unconfirmed"],
	] as const) {
		network.use(http.put(issueUrl, () => new Response(null, { status })));
		await act(async () => {
			await expect(operation.result.current.selectIssue(forgeDirectory)).rejects.toMatchObject({ outcome });
		});
		expect(refresh.request).toBeUndefined();
		expect(summary.result.current.data).toEqual(workspaceSummariesResult());
	}
	const save = network.deferResponse();
	network.use(
		http.put(issueUrl, ({ request }) => save.handle(request)),
		http.get(`${issueUrl}/chunk-plans`, () => Response.json(catalog(forgeDirectory))),
	);
	let completion: ReturnType<typeof operation.result.current.selectIssue>;
	await act(async () => {
		completion = operation.result.current.selectIssue(forgeDirectory);
	});
	await waitFor(() => expect(save.request).toBeDefined());
	operation.unmount();
	await act(async () => {
		save.release(Response.json(saved));
		await expect(completion).resolves.toEqual(saved);
	});
	await waitFor(() => expect(refresh.request?.url).toBe(summariesUrl));
	await waitFor(() => expect(summary.result.current.data?.current.currentIssue).toEqual(saved));
	expect(refresh.state).toBe("pending");
	expect(summary.result.current.isRefetchError).toBe(true);
	await act(async () => refresh.release(Response.json(workspaceSummariesResult(saved))));
	await waitFor(() => expect(summary.result.current.isSuccess).toBe(true));
});

it("retires a pre-reload catalog read and publishes the accepted catalog without waiting for the hub", async () => {
	const client = suite.createQueryClient();
	const wrapper = ({ children }: PropsWithChildren) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const obsolete = suite.defer<Response>({
		label: "pre-reload catalog",
		unfinished: { type: "resolve", value: Response.json(catalog("plans/42-Old")) },
	});
	const unconfiguredHub: ServerHubSelection = {
		source: { status: "unconfigured", url: null },
		servers: null,
		lastSuccessAt: null,
		error: null,
		stale: false,
	};
	const slowHub = suite.defer<Response>({
		label: "post-reload hub inspection",
		unfinished: { type: "resolve", value: Response.json(unconfiguredHub) },
	});
	let hubCalls = 0;
	let oldSignal: AbortSignal | undefined;
	let catalogCalls = 0;
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
		const url = new URL(String(input));
		if (url.pathname === "/api/configuration/reload") return Response.json(configurationReloadResult());
		if (url.pathname === "/api/workspace/agents") return Response.json(workspaceAgentsResult());
		if (url.pathname === "/api/workspaces/agents") return Response.json(crossWorkspaceAgentsResult());
		if (url.pathname === "/api/workspaces/summaries") return Response.json(workspaceSummariesResult());
		if (url.pathname === "/api/server-hub/selection") {
			if (++hubCalls === 2) return slowHub.promise;
			return Response.json(unconfiguredHub);
		}
		if (url.pathname === "/api/issues/current/chunk-plans") {
			if (++catalogCalls === 1) {
				oldSignal = options?.signal as AbortSignal;
				return obsolete.promise;
			}
			return Response.json(catalog("plans/43-Accepted"));
		}
		throw new Error(`Unexpected operation: ${url.pathname}`);
	});
	try {
		render(
			<ForgeTheme env="test">
				<WorkspaceSidebar open overlay={false} onCollapse={() => {}} collapseRef={null} />
			</ForgeTheme>,
			{ wrapper },
		);
		const reader = renderHook(() => useCatalogReader(), { wrapper });
		const operation = renderHook(useLocalConfigurationActions, { wrapper });
		await waitFor(() => expect(oldSignal).toBeDefined());
		await waitFor(() => expect(client.isFetching({ queryKey: ["server-hub-selection"] })).toBe(0));
		let completion: Promise<ConfigurationReload> | undefined;
		await act(async () => {
			completion = operation.result.current.reload();
		});
		await waitFor(() => expect(hubCalls).toBe(2));
		await waitFor(() => expect(reader.result.current.catalog.data?.issue?.forgeDirectory).toBe("plans/43-Accepted"));
		expect(oldSignal?.aborted).toBe(true);
		await act(async () => {
			obsolete.resolve(Response.json(catalog("plans/42-Old")));
		});
		expect(reader.result.current.catalog.data?.issue?.forgeDirectory).toBe("plans/43-Accepted");
		expect(catalogCalls).toBe(2);
		await act(async () => {
			slowHub.resolve(Response.json(unconfiguredHub));
			await completion;
		});
	} finally {
		fetch.mockRestore();
	}
});
