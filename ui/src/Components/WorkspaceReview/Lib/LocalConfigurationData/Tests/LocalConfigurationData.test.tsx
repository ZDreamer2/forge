// @vitest-environment jsdom
import type { ChunkPlanCatalog, ConfigurationReload, ServerHubSelection } from "@forge/api-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import { configurationReloadResult } from "../../../../../Lib/Testing/Testing";
import { ForgeTheme } from "../../../../ForgeTheme/ForgeTheme";
import { ServerSwitcher } from "../../../Components/ServerSwitcher/ServerSwitcher";
import { useChunkPlans } from "../../ChunkPlansData/ChunkPlansData";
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
	const reader = renderHook(() => useCurrentIssue(), { wrapper });
	const plans = renderHook(() => useCatalogReader(), { wrapper });
	const operation = renderHook(() => useReloadLocalConfiguration(), { wrapper });
	await waitFor(() => expect(reader.result.current.data?.issue?.forgeDirectory).toBe(directory));
	await waitFor(() => expect(plans.result.current.catalog.data?.issue?.forgeDirectory).toBe(directory));
	await act(async () => {
		const result = await operation.result.current.mutateAsync();
		expect(result).toEqual(partial);
	});
	await waitFor(() => expect(operation.result.current.isSuccess).toBe(true));
	expect(operation.result.current.data?.concerns.serverHubUrl).toEqual(partial.concerns.serverHubUrl);
	expect(reader.result.current.data?.issue?.forgeDirectory).toBe("plans/43-AcceptedDespiteHubRejection");
	expect(plans.result.current.catalog.data?.issue?.forgeDirectory).toBe("plans/43-AcceptedDespiteHubRejection");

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
	expect(plans.result.current.catalog.data?.issue?.forgeDirectory).toBe(directory);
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
	const operation = renderHook(() => useReloadLocalConfiguration(), { wrapper });
	await waitFor(() => expect(reader.result.current.catalog.isSuccess).toBe(true));
	await act(async () => {
		await expect(operation.result.current.mutateAsync()).rejects.toThrow("Configuration reload failed");
	});
	expect(catalogCalls).toBe(2);
	await waitFor(() => expect(operation.result.current.isError).toBe(true));
	expect(reader.result.current.catalog.data?.stale).toBe(true);
	expect(reader.result.current.catalog.data?.defaultPlanPath).toBe("plans/42-Retained/10-Plan/ChunkPlan.md");
	network.use(
		http.post("http://localhost/api/configuration/reload", () => Response.json(configurationReloadResult())),
		http.get("http://localhost/api/issues/current/chunk-plans", () => new Response(null, { status: 503 })),
	);
	await act(async () => {
		await operation.result.current.mutateAsync();
	});
	await waitFor(() => expect(reader.result.current.catalog.isError).toBe(true));
	expect(operation.result.current.isSuccess).toBe(true);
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
				<ServerSwitcher workspaceIdentity="Workspace" />
			</ForgeTheme>,
			{ wrapper },
		);
		const reader = renderHook(() => useCatalogReader(), { wrapper });
		const operation = renderHook(() => useReloadLocalConfiguration(), { wrapper });
		await waitFor(() => expect(oldSignal).toBeDefined());
		await waitFor(() => expect(client.isFetching({ queryKey: ["server-hub-selection"] })).toBe(0));
		let completion: Promise<ConfigurationReload> | undefined;
		await act(async () => {
			completion = operation.result.current.mutateAsync();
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
