// @vitest-environment jsdom
import type { WorkspaceFileDiff } from "@forge/api-contract";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { type ComparisonSelection, workingChanges } from "../../../Internal/comparisonSelection";
import { useChangeSetAnalysis, useSelectedFile } from "../ChangeSetData";

const suite = createTestSuiteLifecycle({
	browser: {},
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});
const facts = {
	root: ".",
	codebases: {},
	handlers: {},
	nodes: { a: { kind: "modified" }, "same.ts": { kind: "modified" } },
	guidance: { workspace: [], codebases: {} },
};

it("reads analysis independently and coalesces refresh with initial and retained-data reads", async () => {
	const network = suite.createHttpScenario();
	const initial = network.deferResponse();
	let calls = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			calls++;
			return initial.handle(request);
		}),
	);
	const queryClient = suite.createQueryClient();
	const { result } = renderHook(() => useChangeSetAnalysis(), {
		wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	});
	await waitFor(() => expect(initial.request).toBeDefined());
	const refresh = result.current.refresh();
	await act(async () => {
		initial.release(Response.json(facts));
		await refresh;
	});
	await waitFor(() => expect(result.current.analysis.data?.root).toBe("."));
	expect(calls).toBe(1);

	const pending = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			calls++;
			return pending.handle(request);
		}),
	);
	let first!: ReturnType<typeof result.current.refresh>;
	let second!: ReturnType<typeof result.current.refresh>;
	act(() => {
		first = result.current.refresh();
		second = result.current.refresh();
	});
	await waitFor(() => expect(pending.request).toBeDefined());
	expect(result.current.analysis.data?.root).toBe(".");
	await act(async () => {
		pending.release(Response.json(facts));
		await Promise.all([first, second]);
	});
	expect(calls).toBe(2);
});

it("starts on subscription and leaves a failed read local without an automatic retry", async () => {
	let calls = 0;
	suite.createHttpScenario(
		http.get("http://localhost/api/changes/analysis", () => {
			calls++;
			return new Response("offline", { status: 503 });
		}),
	);
	const queryClient = suite.createQueryClient();
	expect(calls).toBe(0);
	const { result } = renderHook(() => useChangeSetAnalysis(), {
		wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
	});
	await waitFor(() => expect(result.current.analysis.isError).toBe(true));
	expect(result.current.updating).toBe(false);
	expect(result.current.analysis.failureCount).toBe(1);
	expect(calls).toBe(1);
});

function textFile(path: string, patch: string, context: 3 | "all" = 3): WorkspaceFileDiff {
	return {
		kind: "text",
		path,
		patch,
		context,
		repo: ".",
		baseline: { kind: "unborn" },
		codebases: {},
		changeKind: "modified",
		base: { path, present: true, kind: "file", mode: "100644" },
		current: { path, present: true, kind: "file", mode: "100644" },
		statistics: { added: 1, removed: 1, binary: false },
	};
}

function useFileReader(path: string, selection: ComparisonSelection = workingChanges) {
	const selected = useSelectedFile(path, selection);
	return { ...selected, file: { ...selected.file }, complete: { ...selected.complete } };
}

function readers() {
	const queryClient = suite.createQueryClient();
	return {
		queryClient,
		wrapper: ({ children }: { children: React.ReactNode }) => (
			<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
		),
	};
}

it("encodes canonical unusual paths and coalesces independent short and complete readers", async () => {
	const path = 'repo/雪 & # ?% "file".ts';
	const network = suite.createHttpScenario();
	const short = network.deferResponse();
	const all = network.deferResponse();
	const requests: string[] = [];
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const url = new URL(request.url);
			expect(url.searchParams.get("path")).toBe(path);
			const context = url.searchParams.get("context");
			requests.push(context ?? "");
			return (context === "all" ? all : short).handle(request);
		}),
	);
	const { wrapper } = readers();
	const first = renderHook(() => useFileReader(path), { wrapper });
	const second = renderHook(() => useFileReader(path), { wrapper });
	await waitFor(() => expect(short.request).toBeDefined());
	expect(requests).toEqual(["3"]);
	await act(async () => short.release(Response.json(textFile(path, "short"))));
	await waitFor(() => expect(first.result.current.file.data).toEqual(textFile(path, "short")));
	let expansion!: ReturnType<typeof first.result.current.loadComplete>;
	let repeated!: ReturnType<typeof second.result.current.loadComplete>;
	act(() => {
		expansion = first.result.current.loadComplete();
		repeated = second.result.current.loadComplete();
	});
	await waitFor(() => expect(all.request).toBeDefined());
	expect(first.result.current.file.data).toEqual(textFile(path, "short"));
	await act(async () => {
		all.release(Response.json(textFile(path, "complete", "all")));
		await Promise.all([expansion, repeated]);
	});
	expect(requests).toEqual(["3", "all"]);
	await waitFor(() => expect(second.result.current.complete.data).toEqual(textFile(path, "complete", "all")));
});

it("disposes old selection requests and ignores an abort-ignoring late completion", async () => {
	const late = suite.defer<Response>({
		label: "obsolete selected file",
		unfinished: { type: "resolve", value: Response.json(textFile("a", "late")) },
	});
	const requests: AbortSignal[] = [];
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
		const url = new URL(String(input));
		if (url.searchParams.get("path") === "a") {
			requests.push(options?.signal as AbortSignal);
			return late.promise;
		}
		return Response.json(textFile("b", "current"));
	});
	const { wrapper, queryClient } = readers();
	try {
		const { result, rerender, unmount } = renderHook(({ path }) => useFileReader(path), {
			wrapper,
			initialProps: { path: "a" },
		});
		await waitFor(() => expect(requests).toHaveLength(1));
		rerender({ path: "b" });
		await waitFor(() => expect(result.current.file.data).toEqual(textFile("b", "current")));
		expect(requests[0]?.aborted).toBe(true);
		await act(async () => late.resolve(Response.json(textFile("a", "late"))));
		expect(result.current.file.data).toEqual(textFile("b", "current"));
		unmount();
		// Query's zero-delay inactive retention is a third-party cache timer.
		await waitFor(() => expect(queryClient.getQueryCache().getAll()).toHaveLength(0));
	} finally {
		fetch.mockRestore();
	}
});

it("a same-path reload retires complete context and requires a fresh complete read", async () => {
	let shortCalls = 0;
	let completeCalls = 0;
	suite.createHttpScenario(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const all = new URL(request.url).searchParams.get("context") === "all";
			return Response.json(textFile("a", String(all ? ++completeCalls : ++shortCalls), all ? "all" : 3));
		}),
	);
	const { wrapper } = readers();
	const { result } = renderHook(() => useFileReader("a"), { wrapper });
	await waitFor(() => expect(result.current.file.isSuccess).toBe(true));
	await act(async () => {
		await result.current.loadComplete();
	});
	await waitFor(() => expect(result.current.complete.isSuccess).toBe(true));
	await act(async () => {
		await result.current.reload();
	});
	await waitFor(() => expect(result.current.complete.data).toBeUndefined());
	expect(result.current.file.data).toEqual(textFile("a", "2"));
	expect(completeCalls).toBe(1);
	await act(async () => {
		await result.current.loadComplete();
	});
	await waitFor(() => expect(result.current.complete.data).toEqual(textFile("a", "2", "all")));
});

it("selection disposal cancels both short and complete work and revisits read again", async () => {
	const network = suite.createHttpScenario();
	const complete = network.deferResponse();
	let calls = 0;
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const url = new URL(request.url);
			if (url.searchParams.get("context") === "all") return complete.handle(request);
			calls++;
			const path = url.searchParams.get("path") ?? "";
			return Response.json(textFile(path, String(calls)));
		}),
	);
	const { wrapper } = readers();
	const { result, rerender } = renderHook(({ path }) => useFileReader(path), { wrapper, initialProps: { path: "a" } });
	await waitFor(() => expect(result.current.file.isSuccess).toBe(true));
	act(() => {
		void result.current.loadComplete();
	});
	await waitFor(() => expect(complete.request).toBeDefined());
	rerender({ path: "b" });
	await waitFor(() => expect(result.current.file.data).toEqual(textFile("b", "2")));
	expect(complete.request?.signal.aborted).toBe(true);
	rerender({ path: "a" });
	await waitFor(() => expect(result.current.file.data).toEqual(textFile("a", "3")));
	expect(result.current.complete.data).toBeUndefined();
});

it("Refresh retires complete context and coalesces calls through the retained short reload", async () => {
	const network = suite.createHttpScenario();
	const obsolete = network.deferResponse();
	let fileCalls = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json(facts)),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			if (new URL(request.url).searchParams.get("context") === "all") return obsolete.handle(request);
			return Response.json(textFile("a", String(++fileCalls)));
		}),
	);
	const { wrapper } = readers();
	const { result } = renderHook(() => ({ changes: useChangeSetAnalysis(), selected: useFileReader("a") }), { wrapper });
	await waitFor(() => expect(result.current.selected.file.isSuccess).toBe(true));
	act(() => {
		void result.current.selected.loadComplete();
	});
	await waitFor(() => expect(obsolete.request).toBeDefined());
	await waitFor(() => expect(result.current.changes.analysis.isSuccess).toBe(true));
	const refreshedAnalysis = network.deferResponse();
	const refreshed = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/analysis", ({ request }) => refreshedAnalysis.handle(request)),
		http.get("http://localhost/api/changes/file", ({ request }) => refreshed.handle(request)),
	);
	let finished = false;
	act(() => {
		void result.current.changes.refresh().then(() => {
			finished = true;
		});
	});
	await waitFor(() => expect(refreshedAnalysis.request).toBeDefined());
	expect(refreshed.request).toBeUndefined();
	expect(obsolete.request?.signal.aborted).toBe(true);
	await act(async () => refreshedAnalysis.release(new Response(null, { status: 503 })));
	await waitFor(() => expect(refreshed.request).toBeDefined());
	expect(finished).toBe(false);
	expect(result.current.selected.file.data).toEqual(textFile("a", "1"));
	expect(result.current.changes.updating).toBe(true);

	const retriedAnalysis = network.deferResponse();
	const retriedFile = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/analysis", ({ request }) => retriedAnalysis.handle(request)),
		http.get("http://localhost/api/changes/file", ({ request }) => retriedFile.handle(request)),
	);
	let repeated!: Promise<void>;
	act(() => {
		repeated = result.current.changes.refresh();
	});
	expect(result.current.changes.refreshing).toBe(true);
	expect(retriedAnalysis.request).toBeUndefined();
	await act(async () => {
		refreshed.release(Response.json(textFile("a", "retained pin")));
		await repeated;
	});
	expect(finished).toBe(true);
	expect(result.current.changes.refreshing).toBe(false);
	expect(result.current.changes.analysis.isError).toBe(true);
	expect(retriedAnalysis.request).toBeUndefined();

	let recovery!: Promise<void>;
	act(() => {
		recovery = result.current.changes.refresh();
	});
	await waitFor(() => expect(retriedAnalysis.request).toBeDefined());
	expect(finished).toBe(true);
	expect(retriedFile.request).toBeUndefined();
	await act(async () => retriedAnalysis.release(Response.json(facts)));
	await waitFor(() => expect(retriedFile.request).toBeDefined());
	await act(async () => {
		retriedFile.release(Response.json(textFile("a", "recovered")));
		await recovery;
	});
	await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("a", "recovered")));
	expect(result.current.changes.analysis.isSuccess).toBe(true);
	expect(result.current.selected.complete.data).toBeUndefined();
});

it("keeps failures independent, preserves short content on context failure and retries explicitly", async () => {
	const network = suite.createHttpScenario();
	let analysisCalls = 0;
	let fileCalls = 0;
	let completeCalls = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => {
			analysisCalls++;
			return new Response("unavailable", { status: 503 });
		}),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			if (new URL(request.url).searchParams.get("context") === "all") {
				completeCalls++;
				return new Response("context unavailable", { status: 503 });
			}
			fileCalls++;
			return Response.json(textFile("a", "short"));
		}),
	);
	const { wrapper } = readers();
	const { result } = renderHook(() => ({ changes: useChangeSetAnalysis(), selected: useFileReader("a") }), { wrapper });
	await waitFor(() => expect(result.current.changes.analysis.isError).toBe(true));
	await waitFor(() => expect(result.current.selected.file.isSuccess).toBe(true));
	await act(async () => {
		await result.current.selected.loadComplete();
	});
	await waitFor(() => expect(result.current.selected.complete.isError).toBe(true));
	expect(result.current.selected.file.data).toEqual(textFile("a", "short"));
	expect([analysisCalls, fileCalls, completeCalls]).toEqual([1, 1, 1]);
	network.use(http.get("http://localhost/api/changes/file", () => Response.json(textFile("a", "complete", "all"))));
	await act(async () => {
		await result.current.selected.loadComplete();
	});
	await waitFor(() => expect(result.current.selected.complete.isSuccess).toBe(true));
	network.use(http.get("http://localhost/api/changes/file", () => new Response("offline", { status: 503 })));
	await act(async () => {
		await result.current.selected.reload();
	});
	await waitFor(() => expect(result.current.selected.file.isError).toBe(true));
	expect(result.current.selected.file.data).toEqual(textFile("a", "short"));
	expect(result.current.selected.complete.data).toBeUndefined();
	let blockedReads = 0;
	network.use(
		http.get("http://localhost/api/changes/file", () => {
			blockedReads++;
			return Response.json(textFile("a", "must not hydrate", "all"));
		}),
	);
	await act(async () => {
		await result.current.selected.loadComplete();
	});
	expect(blockedReads).toBe(0);
	expect(result.current.selected.complete.data).toBeUndefined();
	expect(analysisCalls).toBe(1);
	network.use(http.get("http://localhost/api/changes/file", () => Response.json(textFile("a", "retried"))));
	await act(async () => {
		await result.current.selected.reload();
	});
	await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("a", "retried")));
	expect(result.current.changes.analysis.isError).toBe(true);
});

it("reads and retries while offline without automatic reconnect or focus refreshes", async () => {
	let calls = 0;
	suite.createHttpScenario(
		http.get("http://localhost/api/changes/file", () => {
			calls++;
			return Response.json(textFile("a", String(calls)));
		}),
	);
	const { wrapper } = readers();
	onlineManager.setOnline(false);
	try {
		const { result } = renderHook(() => useFileReader("a"), { wrapper });
		await waitFor(() => expect(result.current.file.data).toEqual(textFile("a", "1")));
		await act(async () => {
			await result.current.reload();
		});
		await waitFor(() => expect(result.current.file.data).toEqual(textFile("a", "2")));
		await act(async () => {
			onlineManager.setOnline(true);
			window.dispatchEvent(new Event("focus"));
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(calls).toBe(2);
	} finally {
		onlineManager.setOnline(true);
	}
});

it("Refresh prevents an abort-ignoring obsolete complete result from resurfacing", async () => {
	const obsolete = suite.defer<Response>({
		label: "obsolete complete observation",
		unfinished: { type: "resolve", value: Response.json(textFile("a", "obsolete", "all")) },
	});
	let completeSignal: AbortSignal | undefined;
	let shortCalls = 0;
	let completeCalls = 0;
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith("/analysis")) return Response.json(facts);
		if (url.searchParams.get("context") === "all") {
			completeCalls++;
			if (completeCalls === 1) {
				completeSignal = options?.signal as AbortSignal;
				return obsolete.promise;
			}
			return Response.json(textFile("a", "fresh complete", "all"));
		}
		return Response.json(textFile("a", String(++shortCalls)));
	});
	const { wrapper } = readers();
	try {
		const { result } = renderHook(() => ({ changes: useChangeSetAnalysis(), selected: useFileReader("a") }), {
			wrapper,
		});
		await waitFor(() => expect(result.current.selected.file.isSuccess).toBe(true));
		let expansion!: ReturnType<typeof result.current.selected.loadComplete>;
		act(() => {
			expansion = result.current.selected.loadComplete();
		});
		await waitFor(() => expect(completeSignal).toBeDefined());
		await act(async () => {
			await result.current.changes.refresh();
		});
		await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("a", "2")));
		expect(completeSignal?.aborted).toBe(true);
		await act(async () => {
			obsolete.resolve(Response.json(textFile("a", "obsolete", "all")));
			await expansion;
		});
		expect(result.current.selected.complete.data).toBeUndefined();
		await act(async () => {
			await result.current.selected.loadComplete();
		});
		await waitFor(() => expect(result.current.selected.complete.data).toEqual(textFile("a", "fresh complete", "all")));
		expect(completeCalls).toBe(2);
	} finally {
		fetch.mockRestore();
	}
});

it("does not acquire complete context during a replacing short read or after selection disposal", async () => {
	const network = suite.createHttpScenario();
	let allCalls = 0;
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const context = new URL(request.url).searchParams.get("context") === "all" ? "all" : 3;
			if (context === "all") allCalls++;
			return Response.json(textFile("a", "initial", context));
		}),
	);
	const { wrapper } = readers();
	const { result, unmount } = renderHook(() => useFileReader("a"), { wrapper });
	await waitFor(() => expect(result.current.file.isSuccess).toBe(true));
	await act(async () => {
		await result.current.loadComplete();
	});
	await waitFor(() => expect(result.current.complete.isSuccess).toBe(true));
	const replacing = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			if (new URL(request.url).searchParams.get("context") === "all") {
				allCalls++;
				return Response.json(textFile("a", "premature", "all"));
			}
			return replacing.handle(request);
		}),
	);
	let replacement!: ReturnType<typeof result.current.reload>;
	act(() => {
		replacement = result.current.reload();
	});
	await waitFor(() => expect(replacing.request).toBeDefined());
	await act(async () => {
		await result.current.loadComplete();
	});
	expect(allCalls).toBe(1);
	expect(result.current.complete.data).toBeUndefined();
	await act(async () => {
		replacing.release(Response.json(textFile("a", "replacement")));
		await replacement;
	});
	await waitFor(() => expect(result.current.file.data).toEqual(textFile("a", "replacement")));
	const disposedExpansion = result.current.loadComplete;
	unmount();
	await act(async () => {
		await disposedExpansion();
	});
	expect(allCalls).toBe(1);
});

it("concurrent comparison refreshes coalesce and refresh active short readers", async () => {
	const network = suite.createHttpScenario();
	let fileCalls = 0;
	let analysisCalls = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => {
			analysisCalls++;
			return Response.json(facts);
		}),
		http.get("http://localhost/api/changes/file", () => {
			fileCalls++;
			return Response.json(textFile("a", "initial"));
		}),
	);
	const { wrapper } = readers();
	const { result } = renderHook(() => ({ changes: useChangeSetAnalysis(), selected: useFileReader("a") }), { wrapper });
	await waitFor(() => expect(result.current.selected.file.isSuccess).toBe(true));
	await waitFor(() => expect(result.current.changes.analysis.isSuccess).toBe(true));
	const pending = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			fileCalls++;
			return pending.handle(request);
		}),
	);
	let first!: ReturnType<typeof result.current.changes.refresh>;
	let second!: ReturnType<typeof result.current.changes.refresh>;
	act(() => {
		first = result.current.changes.refresh();
		second = result.current.changes.refresh();
	});
	await waitFor(() => expect(pending.request).toBeDefined());
	expect(fileCalls).toBe(2);
	await act(async () => {
		pending.release(Response.json(textFile("a", "refreshed")));
		await Promise.all([first, second]);
	});
	await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("a", "refreshed")));
	expect(analysisCalls).toBe(2);
});

it("identifies identical successful short observations without relying on data identity or clock time", async () => {
	suite.createHttpScenario(http.get("http://localhost/api/changes/file", () => Response.json(textFile("a", "same"))));
	const { wrapper } = readers();
	const { result } = renderHook(() => useFileReader("a"), { wrapper });
	await waitFor(() => expect(result.current.file.isSuccess).toBe(true));
	const observation = result.current.observation;
	const first = result.current.file.data;
	await act(async () => {
		await result.current.reload();
	});
	await waitFor(() => expect(result.current.observation).toBe(observation + 1));
	expect(result.current.file.data).toBe(first);
});

it("isolates same-path comparisons and prevents an obsolete refresh from refetching the new selection", async () => {
	const plan: ComparisonSelection = { kind: "chunk-plan", planPath: "plans/雪 & ?/10-Plan/ChunkPlan.md" };
	const late = suite.defer<Response>({
		label: "obsolete comparison refresh",
		unfinished: { type: "resolve", value: Response.json({ ...facts, root: "obsolete" }) },
	});
	let workingAnalysisCalls = 0;
	let planFileCalls = 0;
	let oldRequestStarted = false;
	let rejectPlanAnalysis = false;
	const requests: string[] = [];
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		const url = new URL(String(input));
		const isPlan = url.searchParams.get("comparison") === "chunk-plan";
		if (isPlan) expect(url.searchParams.get("planPath")).toBe(plan.planPath);
		const source = isPlan ? "plan" : "working";
		const analysis = url.pathname.endsWith("/analysis");
		requests.push(`${source}:${analysis ? "analysis" : url.searchParams.get("context")}`);
		if (analysis) {
			if (!isPlan && ++workingAnalysisCalls === 2) {
				oldRequestStarted = true;
				return late.promise;
			}
			if (isPlan && rejectPlanAnalysis) return new Response(null, { status: 503 });
			return Response.json({ ...facts, root: source });
		}
		expect(url.searchParams.get("path")).toBe("same.ts");
		const context = url.searchParams.get("context") === "all" ? "all" : 3;
		if (isPlan && context === 3) planFileCalls++;
		return Response.json(textFile("same.ts", `${source}:${context}`, context));
	});
	const { wrapper } = readers();
	try {
		const { result, rerender } = renderHook(
			({ selection }: { selection: ComparisonSelection }) => {
				// Keep the old analysis alive so its refresh continuation settles after returning.
				useChangeSetAnalysis(workingChanges);
				return { changes: useChangeSetAnalysis(selection), selected: useFileReader("same.ts", selection) };
			},
			{ wrapper, initialProps: { selection: workingChanges } },
		);
		await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("same.ts", "working:3")));
		await act(async () => {
			await result.current.selected.loadComplete();
		});
		await waitFor(() =>
			expect(result.current.selected.complete.data).toEqual(textFile("same.ts", "working:all", "all")),
		);
		let oldRefresh!: Promise<void>;
		act(() => {
			oldRefresh = result.current.changes.refresh();
		});
		await waitFor(() => expect(oldRequestStarted).toBe(true));
		rerender({ selection: plan });
		await waitFor(() => expect(result.current.changes.analysis.data?.root).toBe("plan"));
		await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("same.ts", "plan:3")));
		expect(result.current.selected.complete.data).toBeUndefined();
		rerender({ selection: workingChanges });
		await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("same.ts", "working:3")));
		const before = [...requests];
		await act(async () => {
			late.resolve(Response.json({ ...facts, root: "obsolete" }));
			await oldRefresh;
		});
		expect(requests).toEqual(before);
		rerender({ selection: plan });
		await waitFor(() => expect(result.current.selected.file.data).toEqual(textFile("same.ts", "plan:3")));
		expect(result.current.changes.analysis.data?.root).toBe("plan");
		expect(planFileCalls).toBe(2);
		await act(async () => {
			await result.current.selected.loadComplete();
		});
		await waitFor(() => expect(result.current.selected.complete.data).toEqual(textFile("same.ts", "plan:all", "all")));
		rejectPlanAnalysis = true;
		requests.length = 0;
		await act(async () => {
			await result.current.changes.refresh();
		});
		await waitFor(() => expect(result.current.changes.analysis.isError).toBe(true));
		expect(requests).toEqual(["plan:analysis", "plan:3"]);
		expect(planFileCalls).toBe(3);
		expect(result.current.selected.complete.data).toBeUndefined();
	} finally {
		fetch.mockRestore();
	}
});
