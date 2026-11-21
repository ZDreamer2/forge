// @vitest-environment jsdom
import type { ConfigurationReload } from "@forge/api-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it } from "vitest";
import { configurationReloadResult } from "../../../../../Lib/Testing/Testing";
import { useCurrentIssue } from "../../CurrentIssueData/CurrentIssueData";
import { useReloadLocalConfiguration } from "../LocalConfigurationData";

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
	const network = suite.createHttpScenario(
		http.get("http://localhost/api/current-issue", () =>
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
	const reader = renderHook(() => useCurrentIssue(), { wrapper });
	const operation = renderHook(() => useReloadLocalConfiguration(), { wrapper });
	await waitFor(() => expect(reader.result.current.data?.issue?.forgeDirectory).toBe(directory));
	await act(async () => {
		const result = await operation.result.current.mutateAsync();
		expect(result).toEqual(partial);
	});
	await waitFor(() => expect(operation.result.current.isSuccess).toBe(true));
	expect(operation.result.current.data?.concerns.serverHubUrl).toEqual(partial.concerns.serverHubUrl);
	expect(reader.result.current.data?.issue?.forgeDirectory).toBe("plans/43-AcceptedDespiteHubRejection");

	const pending = network.deferResponse();
	network.use(http.post("http://localhost/api/configuration/reload", ({ request }) => pending.handle(request)));
	let completion: Promise<ConfigurationReload> | undefined;
	await act(async () => {
		completion = operation.result.current.mutateAsync();
	});
	await waitFor(() => expect(pending.request).toBeDefined());
	operation.unmount();
	directory = "plans/44-CompletedAfterUnmount";
	const accepted = configurationReloadResult();
	await act(async () => {
		pending.release(Response.json(accepted));
		expect(await completion).toEqual(accepted);
	});
	await waitFor(() => expect(reader.result.current.data?.issue?.forgeDirectory).toBe(directory));
});
