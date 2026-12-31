// @vitest-environment jsdom
import type {
	AnalysisWireNode,
	GitCommitsIdentity,
	GitLabMrIdentity,
	WorkspaceAnalysis,
	WorkspaceFileDiff,
	WorkspaceIdentity,
} from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { fileObservation, reviewContextHandlers } from "../Lib/Testing/Testing";

vi.mock(
	"../Components/WorkspaceShell/Components/ChangesReview/Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer",
	async () => (await import("../Lib/Testing/Testing")).rendererBoundary(),
);

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});
const special = 'space Ю\t#%?".ts';
const identity: WorkspaceIdentity = {
	workspace: { name: "Diff workspace", root: "/fixture" },
	repositories: [{ path: ".", status: "available", gitRoot: "/fixture" }],
};
function node(path: string, extra: Partial<AnalysisWireNode> = {}): AnalysisWireNode {
	return {
		path,
		children: [],
		classification: { value: "code" },
		effectiveEmphasis: { value: "normal" },
		signals: [],
		signalCounts: { notice: 0, warning: 0 },
		rawTotals: { added: 0, removed: 0 },
		attentionTotals: { added: 0, removed: 0 },
		...extra,
	};
}
function fixture(): WorkspaceAnalysis {
	const entries = [
		node(".", { children: ["a.ts", "b.ts", special, "transition"], signalCounts: { notice: 0, warning: 1 } }),
		...["a.ts", "b.ts", special, "transition", "transition/child.md"].map((path) =>
			node(path, {
				kind: "modified",
				repo: ".",
				statistics: { added: 1, removed: 1, binary: false },
				base: { path, kind: "file", repository: "." },
				current: { path, kind: "file", repository: "." },
			}),
		),
	];
	const nodes = Object.fromEntries(entries.map((entry) => [entry.path, entry]));
	nodes["a.ts"] = node("a.ts", {
		...nodes["a.ts"],
		signals: [{ severity: "warning", message: "Review this source", handler: "workspace" }],
		signalCounts: { notice: 0, warning: 1 },
	});
	nodes.transition = node("transition", {
		...nodes.transition,
		children: ["transition/child.md"],
		current: { path: "transition", kind: "directory", repository: "." },
	});
	nodes["transition/child.md"] = node("transition/child.md", {
		...nodes["transition/child.md"],
		classification: { value: "docs" },
	});
	return { root: ".", nodes, codebases: {}, handlers: {}, guidance: { workspace: [], codebases: {} } };
}
function observation(path: string, context: 3 | "all" = 3, facts = fixture()): WorkspaceFileDiff {
	const entry = facts.nodes[path];
	if (!entry?.kind) throw new Error(`Unexpected selected file ${path}`);
	const result = fileObservation(entry, facts, context);
	if (result.kind !== "text") return result;
	const from = context === "all" ? 1 : 5;
	const to = context === "all" ? 20 : 11;
	const body = Array.from({ length: to - from + 1 }, (_, index) => {
		const line = from + index;
		return line === 8 ? `-old ${path}\n+new ${path}\n` : ` context ${line}\n`;
	}).join("");
	return {
		...result,
		patch: `diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -${from},${to - from + 1} +${from},${to - from + 1} @@\n${body}`,
	};
}
function serve() {
	const reads = { workspace: 0, analysis: 0, files: [] as string[] };
	const network = suite.createHttpScenario(
		...reviewContextHandlers(),
		http.get("http://localhost/api/workspace", () => {
			reads.workspace++;
			return Response.json(identity);
		}),
		http.get("http://localhost/api/changes/analysis", () => {
			reads.analysis++;
			return Response.json(fixture());
		}),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			reads.files.push(request.url);
			const query = new URL(request.url).searchParams;
			return Response.json(observation(query.get("path") ?? "", query.get("context") === "all" ? "all" : 3));
		}),
	);
	return { network, reads };
}
function start(path = "a.ts") {
	window.history.replaceState({}, "", `/?${new URLSearchParams({ path })}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return userEvent.setup();
}
const file = () => within(screen.getByRole("region", { name: "File diff" }));
const text = () => screen.getByLabelText("Rendered diff text");
async function loaded(path = "a.ts") {
	await waitFor(() => expect(text().textContent).toContain(`new ${path}`));
}

it("labels a synthetic patch and displays plan identity without invented Git modes", async () => {
	const { network } = serve();
	const response = observation("a.ts");
	if (response.kind !== "text") throw new Error("Expected text fixture");
	const { mode: _baseMode, ...base } = response.base;
	const { mode: _currentMode, ...current } = response.current;
	network.use(
		http.get("http://localhost/api/changes/file", () =>
			Response.json({
				...response,
				baseline: { kind: "synthetic", planPath: "plans/issue/ChunkPlan.md" },
				base,
				current,
			}),
		),
	);
	start();
	await loaded();
	expect(file().getByText("Synthetic preview")).toBeInTheDocument();
	expect(file().getByText(/Baseline: ChunkPlan plans\/issue\/ChunkPlan.md/)).toBeInTheDocument();
	expect(file().queryByText(/unborn|mode /)).not.toBeInTheDocument();
});

it("contains an unavailable planned entry locally and preserves navigation to another file", async () => {
	const { network } = serve();
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const path = new URL(request.url).searchParams.get("path") ?? "";
			return Response.json(
				path === "a.ts"
					? {
							kind: "unavailable",
							path,
							codebases: {},
							baseline: { kind: "synthetic", planPath: "plans/issue/ChunkPlan.md" },
							diagnostic: {
								path,
								action: "DELETE",
								code: "missing_baseline",
								message: "The baseline file is missing.",
							},
						}
					: observation(path),
			);
		}),
	);
	const user = start();
	expect(await screen.findByText("DELETE a.ts: The baseline file is missing.")).toBeInTheDocument();
	expect(file().queryByText("File observation")).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Show signal details" }));
	expect(screen.getByRole("region", { name: "Signal details" })).toHaveTextContent("Review this source");
	await user.click(screen.getByRole("button", { name: "Select b.ts" }));
	await loaded("b.ts");
	expect(file().queryByText(/baseline file is missing/)).not.toBeInTheDocument();
});

it("loads an encoded direct selection and preserves mode through filters, navigation and history", async () => {
	const { reads } = serve();
	const user = start(special);
	await loaded(special);
	expect(new URL(reads.files[0] ?? "http://invalid").searchParams.get("path")).toBe(special);
	expect(screen.getByRole("button", { name: "Unified", pressed: true })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Split" }));
	await user.click(screen.getByRole("button", { name: "Code", pressed: true }));
	expect(screen.getByText(/outside the current filters/)).toBeInTheDocument();
	expect(text().textContent).toContain(`new ${special}`);
	expect(reads.files).toHaveLength(1);
	await user.click(screen.getByRole("button", { name: "Code", pressed: false }));
	await user.click(screen.getByRole("button", { name: "Select b.ts" }));
	await loaded("b.ts");
	expect(screen.getByRole("button", { name: "Split", pressed: true })).toBeInTheDocument();
	await act(async () => window.history.back());
	await loaded(special);
	await act(async () => window.history.forward());
	await loaded("b.ts");
	expect(screen.getByRole("button", { name: "Split", pressed: true })).toBeInTheDocument();
});

it("contains file failures and retries only that file, retaining usable content after failed Refresh", async () => {
	const { network, reads } = serve();
	network.use(http.get("http://localhost/api/changes/file", () => new Response("failed", { status: 503 })));
	const user = start();
	await screen.findByRole("region", { name: "File diff" });
	expect(await file().findByRole("alert")).toHaveTextContent("Could not load file");
	expect(screen.getByRole("region", { name: "Selected entry metadata" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select b.ts" })).toBeInTheDocument();
	network.use(http.get("http://localhost/api/changes/file", () => Response.json(observation("a.ts"))));
	await user.click(file().getByRole("button", { name: "Retry file" }));
	await loaded();
	expect(reads.workspace).toBe(1);
	expect(reads.analysis).toBe(1);
	network.use(http.get("http://localhost/api/changes/file", () => new Response("failed", { status: 503 })));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	expect(await file().findByRole("alert")).toHaveTextContent("File diff is stale");
	expect(text()).toHaveTextContent("new a.ts");
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled();
	network.use(http.get("http://localhost/api/changes/file", () => Response.json(observation("a.ts"))));
	await user.click(file().getByRole("button", { name: "Retry file" }));
	await waitFor(() => expect(file().queryByRole("alert")).not.toBeInTheDocument());
});

it("retains short content through context failure and incompatible observations, then reloads before expansion", async () => {
	const { network } = serve();
	const user = start();
	await loaded();
	const pending = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			return new URL(request.url).searchParams.get("context") === "all"
				? pending.handle(request)
				: Response.json(observation("a.ts"));
		}),
	);
	expect(file().queryByRole("button", { name: "Load omitted context" })).not.toBeInTheDocument();
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	await waitFor(() => expect(pending.request).toBeDefined());
	expect(file().getByRole("status")).toHaveTextContent("Loading omitted context…");
	expect(text()).toHaveTextContent("new a.ts");
	expect(text()).not.toHaveTextContent("context 1\n");
	await act(async () => pending.release(new Response("failed", { status: 503 })));
	expect(await file().findByRole("alert")).toHaveTextContent("short diff remains available");
	const all = observation("a.ts", "all");
	if (all.kind !== "text") throw new Error("Expected text fixture");
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) =>
			Response.json(
				new URL(request.url).searchParams.get("context") === "all"
					? { ...all, patch: all.patch.replace("+new a.ts", "+newer a.ts") }
					: observation("a.ts"),
			),
		),
	);
	await user.click(file().getByRole("button", { name: "Retry context" }));
	expect(await file().findByRole("alert")).toHaveTextContent("older observation");
	expect(text()).toHaveTextContent("new a.ts");
	expect(text()).not.toHaveTextContent("newer a.ts");
	expect(file().queryByRole("button", { name: "Expand omitted context" })).not.toBeInTheDocument();
	let blockedReads = 0;
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			if (new URL(request.url).searchParams.get("context") === "all") blockedReads++;
			return new Response("short reload unavailable", { status: 503 });
		}),
	);
	await user.click(file().getByRole("button", { name: "Reload file" }));
	await waitFor(() =>
		expect(
			file()
				.getAllByRole("alert")
				.some((element) => element.textContent?.includes("File diff is stale")),
		).toBe(true),
	);
	expect(file().getByText(/This is an older observation/)).toBeInTheDocument();
	expect(text()).toHaveTextContent("new a.ts");
	expect(file().queryByRole("button", { name: "Expand omitted context" })).not.toBeInTheDocument();
	expect(blockedReads).toBe(0);
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) =>
			Response.json(observation("a.ts", new URL(request.url).searchParams.get("context") === "all" ? "all" : 3)),
		),
	);
	await user.click(file().getByRole("button", { name: "Retry file" }));
	await waitFor(() => expect(file().queryByRole("alert")).not.toBeInTheDocument());
	await user.click(await file().findByRole("button", { name: "Expand omitted context" }));
	await waitFor(() => expect(text().textContent).toContain("context 1\n"));
	expect(file().queryByRole("button", { name: "Expand omitted context" })).not.toBeInTheDocument();
});

it("cancels obsolete selection work and retains a disappeared subject address for recovery", async () => {
	const { network } = serve();
	const pending = network.deferResponse();
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) =>
			new URL(request.url).searchParams.get("path") === "a.ts"
				? pending.handle(request)
				: Response.json(observation("b.ts")),
		),
	);
	const user = start();
	await waitFor(() => expect(pending.request).toBeDefined());
	await user.click(screen.getByRole("button", { name: "Select b.ts" }));
	await loaded("b.ts");
	expect(pending.state).toBe("cancelled");
	network.use(
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json({
				root: ".",
				nodes: { ".": node(".") },
				codebases: {},
				handlers: {},
				guidance: { workspace: [], codebases: {} },
			}),
		),
	);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	expect(await screen.findByText(/This entry is unavailable in the requested comparison/)).toBeInTheDocument();
	expect(new URL(window.location.href).searchParams.get("path")).toBe("b.ts");
	expect(screen.queryByRole("region", { name: "File diff" })).not.toBeInTheDocument();
});

it("retires complete context during Refresh and waits for the selected file before acknowledging completion", async () => {
	const { network } = serve();
	const user = start();
	await loaded();
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	await waitFor(() => expect(text().textContent).toContain("context 1\n"));
	const pending = network.deferResponse();
	network.use(http.get("http://localhost/api/changes/file", ({ request }) => pending.handle(request)));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(pending.request).toBeDefined());
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Select b.ts" })).toBeEnabled();
	expect(text()).toHaveTextContent("new a.ts");
	await act(async () => pending.release(new Response("failed", { status: 503 })));
	expect(await file().findByRole("alert")).toHaveTextContent("File diff is stale");
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled();
	expect(text().textContent).not.toContain("context 1\n");
	expect(file().queryByRole("button", { name: "Expand omitted context" })).not.toBeInTheDocument();
	let completeReads = 0;
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const context = new URL(request.url).searchParams.get("context") === "all" ? "all" : 3;
			if (context === "all") completeReads++;
			return Response.json(observation("a.ts", context));
		}),
	);
	await user.click(file().getByRole("button", { name: "Retry file" }));
	await waitFor(() => expect(file().queryByRole("alert")).not.toBeInTheDocument());
	expect(text().textContent).not.toContain("context 1\n");
	await user.click(await file().findByRole("button", { name: "Expand omitted context" }));
	await waitFor(() => expect(text().textContent).toContain("context 1\n"));
	expect(completeReads).toBe(1);
});

it.each([
	["not_changed", "This entry is no longer changed"],
	["metadata_only", "Metadata-only change"],
	["binary", "Binary file"],
	["encoding", "unsupported text encoding"],
	["too_large", "exceeds the text size limit"],
])("explains %s without presenting an empty text diff", async (kind, message) => {
	const { network } = serve();
	const ordinary = observation("a.ts");
	const result =
		kind === "not_changed"
			? { kind, codebases: {} }
			: kind === "metadata_only"
				? { ...ordinary, kind }
				: { ...ordinary, kind: "unsupported", reason: kind, limitBytes: 4194304 };
	network.use(http.get("http://localhost/api/changes/file", () => Response.json(result)));
	start();
	expect(await screen.findByText(new RegExp(message))).toBeInTheDocument();
	expect(screen.queryByLabelText("Rendered diff text")).not.toBeInTheDocument();
	expect(screen.getByRole("region", { name: "Selected entry metadata" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select b.ts" })).toBeInTheDocument();
});

it("contains a real strict-parser error, reports once and preserves signals, metadata and navigation during recovery", async () => {
	const { network } = serve();
	const valid = observation("a.ts");
	if (valid.kind !== "text") throw new Error("Expected text fixture");
	network.use(
		http.get("http://localhost/api/changes/file", () =>
			Response.json({ ...valid, patch: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n" }),
		),
	);
	const report = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		const user = start();
		await screen.findByRole("region", { name: "File diff" });
		expect(await file().findByRole("alert")).toHaveTextContent("could not be rendered");
		expect(report).toHaveBeenCalledTimes(1);
		expect(report).toHaveBeenCalledWith("Unexpected Forge failure", expect.any(Error));
		expect(screen.getByRole("region", { name: "Selected entry metadata" })).toHaveTextContent("Modified entry");
		await user.click(screen.getByRole("button", { name: "Show signal details" }));
		expect(screen.getByRole("region", { name: "Signal details" })).toHaveTextContent("Review this source");
		await user.click(screen.getByRole("button", { name: "Split" }));
		expect(report).toHaveBeenCalledTimes(1);
		network.use(
			http.get("http://localhost/api/changes/file", ({ request }) =>
				Response.json(observation(new URL(request.url).searchParams.get("path") ?? "")),
			),
		);
		await user.click(file().getByRole("button", { name: "Reload file" }));
		await loaded();
		expect(file().queryByRole("alert")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Select b.ts" }));
		await loaded("b.ts");
		expect(report).toHaveBeenCalledTimes(1);
	} finally {
		report.mockRestore();
	}
});

it("loads a transition's own diff alongside its subtree and supports signal-source reveal without replacing the file", async () => {
	const { reads } = serve();
	const user = start("transition");
	await loaded("transition");
	expect(screen.getAllByRole("img", { name: /^2 files,/ }).length).toBeGreaterThan(0);
	expect(screen.getByRole("region", { name: "Selected entry metadata" })).toHaveTextContent("directory");
	await user.click(screen.getByRole("button", { name: "Inspect warnings for ." }));
	await user.click(screen.getByRole("button", { name: "Inspect source a.ts" }));
	await loaded();
	await user.click(screen.getByRole("button", { name: "Code", pressed: true }));
	const count = reads.files.length;
	await user.click(screen.getByRole("button", { name: "Reveal file a.ts" }));
	expect(screen.getByRole("button", { name: "Select a.ts", pressed: true })).toBeInTheDocument();
	expect(text()).toHaveTextContent("new a.ts");
	expect(reads.files).toHaveLength(count);
});

it("refreshes an older summary and patch through the workspace Refresh", async () => {
	const { network, reads } = serve();
	const older = fixture();
	const entry = older.nodes["a.ts"];
	if (!entry) throw new Error("Missing fixture entry");
	entry.statistics = { added: 2, removed: 1, binary: false };
	let reloads = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json(reads.analysis++ === 0 ? older : fixture())),
		http.post("http://localhost/api/configuration/reload", () => {
			reloads++;
			return new Response(null, { status: 500 });
		}),
	);
	const user = start();
	await screen.findByText(/Use Refresh in the workspace header/);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => {
		expect(reads.analysis).toBe(2);
		expect(reads.files).toHaveLength(2);
		expect(file().queryByRole("button", { name: "Refresh summary" })).not.toBeInTheDocument();
	});
	expect(reads.workspace).toBe(2);
	expect(reloads).toBe(1);
});

it.each([false, true])("compares available statistics including binary status (missing: %s)", async (missing) => {
	const { network } = serve();
	const facts = fixture();
	const entry = facts.nodes["a.ts"];
	if (!entry) throw new Error("Missing fixture entry");
	if (missing) delete entry.statistics;
	else entry.statistics = { added: 0, removed: 0, binary: true };
	const response = fileObservation(entry, facts);
	if (response.kind === "not_changed") throw new Error("Expected changed observation");
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json(facts)),
		http.get("http://localhost/api/changes/file", () =>
			Response.json({ ...response, kind: "metadata_only", statistics: { added: 0, removed: 0, binary: false } }),
		),
	);
	start();
	await screen.findByRole("region", { name: "File diff" });
	expect(await file().findByText(/Metadata-only change/)).toBeInTheDocument();
	if (missing) expect(file().queryByText(/analysis summary describes an older/)).not.toBeInTheDocument();
	else expect(file().getByText(/analysis summary describes an older/)).toBeInTheDocument();
});

it("keeps one context recovery action as refusal and request failure replace each other", async () => {
	const { network } = serve();
	const user = start();
	await loaded();
	const all = observation("a.ts", "all");
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			if (new URL(request.url).searchParams.get("context") !== "all") throw new Error("Expected complete read");
			return Response.json({ ...all, kind: "unsupported", reason: "too_large", limitBytes: 4194304 });
		}),
	);
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	expect(await file().findByRole("alert")).toHaveTextContent("Complete context exceeds the text size limit");
	expect(file().getAllByRole("button", { name: "Retry context" })).toHaveLength(1);
	expect(text()).toHaveTextContent("new a.ts");
	network.use(http.get("http://localhost/api/changes/file", () => new Response("unavailable", { status: 503 })));
	await user.click(file().getByRole("button", { name: "Retry context" }));
	await waitFor(() => expect(file().getByRole("alert")).toHaveTextContent("Could not load omitted context"));
	expect(file().getAllByRole("button", { name: "Retry context" })).toHaveLength(1);
	expect(text()).toHaveTextContent("new a.ts");
	expect(text().textContent).not.toContain("context 1\n");
	network.use(http.get("http://localhost/api/changes/file", () => Response.json(all)));
	await user.click(file().getByRole("button", { name: "Retry context" }));
	await waitFor(() => expect(text().textContent).toContain("context 1\n"));
	expect(file().queryByRole("alert")).not.toBeInTheDocument();
	expect(file().queryByRole("button", { name: "Retry context" })).not.toBeInTheDocument();
});

it("retains a synthetic short patch through same-plan context refusals, but rejects another plan", async () => {
	const { network } = serve();
	const baseline = { kind: "synthetic" as const, planPath: "plans/issue/ChunkPlan.md" };
	const short = observation("a.ts");
	const complete = observation("a.ts", "all");
	if (short.kind !== "text" || complete.kind !== "text") throw new Error("Expected text fixtures");
	network.use(http.get("http://localhost/api/changes/file", () => Response.json({ ...short, baseline })));
	const user = start();
	await loaded();
	function refuse(code: string, message: string, planPath = baseline.planPath) {
		network.use(
			http.get("http://localhost/api/changes/file", () =>
				Response.json({
					kind: "unavailable",
					path: "a.ts",
					codebases: {},
					baseline: { ...baseline, planPath },
					diagnostic: { path: "a.ts", action: "UPDATE", code, message },
				}),
			),
		);
	}
	refuse("too_large", "Synthetic patch exceeds the acquisition limit");
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	expect(await file().findByRole("alert")).toHaveTextContent("Complete context exceeds the text size limit");
	expect(text()).toHaveTextContent("new a.ts");
	expect(file().queryByText(/file changed since/)).not.toBeInTheDocument();
	refuse("missing_baseline", "The baseline file is missing.");
	await user.click(file().getByRole("button", { name: "Retry context" }));
	await waitFor(() =>
		expect(file().getByRole("alert")).toHaveTextContent(
			"Complete context is unavailable: The baseline file is missing.",
		),
	);
	expect(text()).toHaveTextContent("new a.ts");
	refuse("too_large", "Synthetic patch exceeds the acquisition limit", "plans/other/ChunkPlan.md");
	await user.click(file().getByRole("button", { name: "Retry context" }));
	await waitFor(() => expect(file().getByRole("alert")).toHaveTextContent("The file changed since this short diff"));
	expect(text()).toHaveTextContent("new a.ts");
	network.use(http.get("http://localhost/api/changes/file", () => Response.json({ ...short, baseline })));
	await user.click(file().getByRole("button", { name: "Reload file" }));
	await file().findByRole("button", { name: "Expand omitted context" });
	network.use(http.get("http://localhost/api/changes/file", () => Response.json({ ...complete, baseline })));
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	await waitFor(() => expect(text().textContent).toContain("context 1\n"));
	expect(file().queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps a complete-patch parser failure in context recovery and reports once across presentation changes", async () => {
	const { network } = serve();
	const report = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		const user = start();
		await loaded();
		const all = observation("a.ts", "all");
		if (all.kind !== "text") throw new Error("Expected text fixture");
		network.use(
			http.get("http://localhost/api/changes/file", ({ request }) => {
				if (new URL(request.url).searchParams.get("context") !== "all") throw new Error("Expected complete read");
				return Response.json({
					...all,
					patch: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n",
				});
			}),
		);
		await user.click(file().getByRole("button", { name: "Expand omitted context" }));
		expect(await file().findByRole("alert")).toHaveTextContent("Could not load omitted context");
		expect(text()).toHaveTextContent("new a.ts");
		expect(report).toHaveBeenCalledExactlyOnceWith("Unexpected Forge failure", expect.any(Error));
		await user.click(screen.getByRole("button", { name: "Split" }));
		await user.click(screen.getByRole("button", { name: "Code", pressed: true }));
		expect(file().getByRole("alert")).toHaveTextContent("short diff remains available");
		expect(report).toHaveBeenCalledTimes(1);
		network.use(http.get("http://localhost/api/changes/file", () => Response.json(all)));
		await user.click(file().getByRole("button", { name: "Retry context" }));
		await waitFor(() => expect(text().textContent).toContain("context 1\n"));
		expect(file().queryByRole("alert")).not.toBeInTheDocument();
		expect(report).toHaveBeenCalledTimes(1);
	} finally {
		report.mockRestore();
	}
});

const savedPin: GitLabMrIdentity = {
	kind: "gitlab-mr",
	repository: ".",
	iid: 42,
	versionId: 7,
	base: "fixture-baseline",
	head: "old-head",
};
// A refreshed merge result can change independently of the saved version.
const nextPin: GitLabMrIdentity = { ...savedPin, head: "new-head", mergeResult: true };

function mrFile(path: string, pin: GitLabMrIdentity, context: 3 | "all" = 3) {
	return { ...observation(path, context), comparison: pin };
}

function startMr() {
	window.history.replaceState({}, "", "/?comparison=gitlab-mr&repo=.&mr=42&path=a.ts");
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return userEvent.setup();
}

it("reconciles the current MR path after Refresh, preserving matching data on failure and reporting a dropped path", async () => {
	const { network } = serve();
	const analysis = network.deferResponse();
	const newFile = network.deferResponse();
	const failedFile = network.deferResponse();
	const reads: string[] = [];
	let current = { ...fixture(), comparison: savedPin };
	let analysisMode: "ready" | "pending" | "fail" = "ready";
	let analyses = 0;
	let fileMode: "initial" | "pending" | "fail" = "initial";
	network.use(
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			if (!new URL(request.url).searchParams.has("comparison")) return Response.json(fixture());
			analyses++;
			if (analysisMode === "pending") return analysis.handle(request);
			if (analysisMode === "fail") return new Response(null, { status: 503 });
			return Response.json(current);
		}),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const query = new URL(request.url).searchParams;
			const path = query.get("path") ?? "";
			reads.push(path);
			if (fileMode === "pending") return newFile.handle(request);
			if (fileMode === "fail") return failedFile.handle(request);
			return Response.json(mrFile(path, current.comparison));
		}),
	);
	const user = startMr();
	await loaded();
	const refresh = () => screen.getByRole("button", { name: "Refresh workspace" });
	const views = screen.getByRole("navigation", { name: "Workspace views" });
	expect(views).toHaveTextContent(/MR \.\s*!42/);

	analysisMode = "pending";
	await user.click(refresh());
	await waitFor(() => expect(analysis.request).toBeDefined());
	await user.click(screen.getByRole("button", { name: "Select b.ts" }));
	await loaded("b.ts");
	expect(reads).toEqual(["a.ts", "b.ts"]);
	expect(screen.queryByText("New MR diff")).not.toBeInTheDocument();

	fileMode = "pending";
	current = { ...fixture(), comparison: nextPin };
	await act(async () => analysis.release(Response.json(current)));
	await waitFor(() => expect(newFile.request).toBeDefined());
	expect(reads).toEqual(["a.ts", "b.ts", "b.ts"]);
	expect(await screen.findByText("New MR diff")).toBeVisible();
	expect(file().getByRole("alert")).toHaveTextContent("does not match the MR diff");
	expect(screen.queryByLabelText("Rendered diff text")).not.toBeInTheDocument();
	expect(file().queryByText("File observation")).not.toBeInTheDocument();
	await act(async () => newFile.release(Response.json(mrFile("b.ts", nextPin))));
	await loaded("b.ts");
	expect(file().getByText(/Historical observation of merge result fixture-\.\.new-head/)).toBeInTheDocument();

	analysisMode = "fail";
	fileMode = "fail";
	await waitFor(() => expect(refresh()).toBeEnabled());
	await user.click(refresh());
	expect(await screen.findByText(/Change summary is stale/)).toBeVisible();
	await waitFor(() => expect(failedFile.request).toBeDefined());
	const retry = screen.getByRole("button", { name: "Retry changes" });
	expect(retry).toBeDisabled();
	await user.click(retry);
	await act(async () => failedFile.release(new Response(null, { status: 503 })));
	await waitFor(() => expect(retry).toBeEnabled());
	expect(analyses).toBe(3);
	expect(await file().findByText(/File diff is stale/)).toBeVisible();
	await loaded("b.ts");
	expect(screen.queryByText("New MR diff")).not.toBeInTheDocument();

	analysisMode = "ready";
	fileMode = "initial";
	current = { ...current, comparison: { ...savedPin, versionId: 5 } };
	await user.click(retry);
	expect(await file().findByText(/Historical observation of saved diff 5/)).toBeInTheDocument();
	expect(screen.getByText("New MR diff")).toBeVisible();

	await waitFor(() => expect(refresh()).toBeEnabled());
	await user.click(refresh());
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(screen.queryByText("New MR diff")).not.toBeInTheDocument();
	await loaded("b.ts");

	const remaining = fixture();
	delete remaining.nodes["b.ts"];
	const root = remaining.nodes["."];
	if (!root) throw new Error("Missing root fixture");
	root.children = root.children.filter((path) => path !== "b.ts");
	current = { ...remaining, comparison: { ...nextPin, versionId: 8 } };
	const before = [...reads];
	await user.click(refresh());
	expect(await screen.findByText("This path is absent from the merge request diff.")).toBeVisible();
	expect(screen.getByRole("button", { name: "Select a.ts" })).toBeVisible();
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(new URL(window.location.href).searchParams.get("path")).toBe("b.ts");
	expect(reads).toEqual(before);
	expect(screen.getByText("New MR diff")).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Changes" }));
	await waitFor(() =>
		expect(within(views).getByRole("button", { name: "Changes" })).toHaveAttribute("aria-current", "page"),
	);
	expect(views).not.toHaveTextContent("!42");
	expect(screen.queryByText("New MR diff")).not.toBeInTheDocument();
});

it("checks short variants and complete context against the MR commits even with the same version ID", async () => {
	const { network } = serve();
	const moved = { ...savedPin, head: "different-head" };
	let short: WorkspaceFileDiff = { kind: "not_changed", codebases: {}, comparison: moved };
	let complete = mrFile("a.ts", moved, "all");
	const requests: string[] = [];
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json({ ...fixture(), comparison: savedPin })),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const context = new URL(request.url).searchParams.get("context") ?? "";
			requests.push(context);
			return Response.json(context === "all" ? complete : short);
		}),
	);

	const user = startMr();
	const refresh = () => screen.getByRole("button", { name: "Refresh workspace" });
	expect(await screen.findByText(/does not match the MR diff/)).toBeVisible();
	expect(file().queryByText(/no longer changed/)).not.toBeInTheDocument();
	expect(requests).toEqual(["3"]);

	short = observation("a.ts");
	await user.click(refresh());
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(file().getByRole("alert")).toHaveTextContent("does not match");
	expect(file().queryByText("File observation")).not.toBeInTheDocument();

	short = mrFile("a.ts", savedPin);
	await user.click(refresh());
	await loaded();
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	expect(await file().findByText(/The file changed since this short diff/)).toBeVisible();
	expect(text()).not.toHaveTextContent("context 1\n");
	await user.click(file().getByRole("button", { name: "Reload file" }));
	const load = await file().findByRole("button", { name: "Expand omitted context" });
	const compatible = mrFile("a.ts", savedPin, "all");
	await waitFor(() => expect(load).toBeEnabled());
	complete = compatible;
	await user.click(load);
	await waitFor(() => expect(text()).toHaveTextContent("context 1"));
	expect(requests).toEqual(["3", "3", "3", "all", "3", "all"]);
});

const localPin: GitCommitsIdentity = {
	kind: "git-commits",
	repository: ".",
	base: "1".repeat(40),
	head: "2".repeat(40),
};

function startLocal(mode: "single" | "range" = "range") {
	const revisions = mode === "single" ? { commit: "HEAD" } : { base: "origin/master~5", head: "origin/master" };
	const search = new URLSearchParams({ comparison: "git-commits", repo: ".", mode, ...revisions, path: "a.ts" });
	window.history.replaceState({}, "", `/?${search}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return userEvent.setup();
}

it("keeps local short context when the resolved head moves and hydrates after reloading the same pin", async () => {
	const { network } = serve();
	const short = observation("a.ts");
	const complete = observation("a.ts", "all");
	if (short.kind !== "text" || complete.kind !== "text") throw new Error("Expected text fixtures");
	const baseline = { kind: "commit", oid: "1".repeat(40) } as const;
	const moved = { ...localPin, head: "3".repeat(40) };
	let shortPin = localPin;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json({ ...fixture(), comparison: localPin })),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const context = new URL(request.url).searchParams.get("context");
			return Response.json(
				context === "all" ? { ...complete, baseline, comparison: moved } : { ...short, baseline, comparison: shortPin },
			);
		}),
	);
	const user = startLocal();
	await loaded();
	await user.click(file().getByRole("button", { name: "Expand omitted context" }));
	expect(await file().findByRole("alert")).toHaveTextContent("The file changed since this short diff");
	expect(text()).toHaveTextContent("new a.ts");
	expect(text().textContent).not.toContain("context 1\n");

	await user.click(file().getByRole("button", { name: "Reload file" }));
	await loaded();
	shortPin = moved;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json({ ...fixture(), comparison: moved })),
	);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await loaded();
	const load = await file().findByRole("button", { name: "Expand omitted context" });
	await user.click(load);
	await waitFor(() => expect(text().textContent).toContain("context 1\n"));
	expect(file().queryByRole("alert")).not.toBeInTheDocument();
});

it("shows the empty Git tree as a root commit's baseline", async () => {
	const { network } = serve();
	const facts = fixture();
	const entry = facts.nodes["a.ts"];
	if (!entry) throw new Error("Missing fixture entry");
	entry.kind = "added";
	entry.statistics = { added: 1, removed: 0, binary: false };
	delete entry.base;
	const response = fileObservation(entry, facts);
	if (response.kind !== "text") throw new Error("Expected text fixture");
	const { mode: _baseMode, ...base } = response.base;
	network.use(
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json({ ...facts, comparison: { ...localPin, base: null } }),
		),
		http.get("http://localhost/api/changes/file", () =>
			Response.json({
				...response,
				base,
				baseline: { kind: "empty-tree" },
				comparison: { ...localPin, base: null },
			}),
		),
	);
	startLocal("single");
	await loaded();
	expect(file().getByText(/Baseline: Empty Git tree/)).toHaveTextContent(
		`Historical observation of commit ${localPin.head}.`,
	);
});

it("admits local file facts only for the accepted range when discovery advances the base", async () => {
	const { network } = serve();
	const next = { ...localPin, base: "3".repeat(40) };
	let facts = fixture();
	let acceptedResponse = localPin;
	let analysisFails = false;
	let short: WorkspaceFileDiff | undefined = { ...observation("a.ts"), comparison: localPin };
	const events: string[] = [];
	network.use(
		http.get("http://localhost/api/workspace", () =>
			Response.json({ ...identity, repositories: [...identity.repositories, { path: "a.ts", status: "missing" }] }),
		),
		http.get("http://localhost/api/changes/analysis", () => {
			events.push("analysis");
			return analysisFails
				? Response.json({ error: { code: "comparison_unavailable", message: "Unavailable" } }, { status: 503 })
				: Response.json({ ...facts, comparison: acceptedResponse });
		}),
		http.get("http://localhost/api/changes/file", () => {
			events.push("file");
			return short ? Response.json(short) : new Response(null, { status: 503 });
		}),
	);
	const user = startLocal();
	const address = window.location.href;
	const refresh = () => screen.getByRole("button", { name: "Refresh workspace" });
	const retry = () => screen.getByRole("button", { name: "Retry changes" });
	const notice = () => screen.queryByText("New commit pair");
	await loaded();
	expect(notice()).not.toBeInTheDocument();

	acceptedResponse = next;
	analysisFails = true;
	short = undefined;
	await user.click(refresh());
	expect(await file().findByText(/File diff is stale/)).toBeVisible();
	expect(text()).toHaveTextContent("new a.ts");
	expect(notice()).not.toBeInTheDocument();
	expect(events).toEqual(["analysis", "file", "analysis", "file"]);

	await waitFor(() => expect(retry()).toBeEnabled());
	short = { ...observation("a.ts"), comparison: next };
	await user.click(retry());
	expect(await file().findByText(/does not match the commit pair/)).toBeVisible();
	expect(file().queryByText("File observation")).not.toBeInTheDocument();
	expect(screen.queryByLabelText("Rendered diff text")).not.toBeInTheDocument();
	expect(notice()).not.toBeInTheDocument();

	await waitFor(() => expect(retry()).toBeEnabled());
	short = { kind: "not_changed", codebases: {}, comparison: localPin };
	analysisFails = false;
	await user.click(retry());
	expect(await screen.findByText("New commit pair")).toBeVisible();
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(file().getByText(/does not match the commit pair/)).toBeVisible();
	expect(file().queryByText(/no longer changed/)).not.toBeInTheDocument();
	expect(window.location.href).toBe(address);

	short = { kind: "not_changed", codebases: {} };
	await user.click(refresh());
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(file().getByText(/does not match the commit pair/)).toBeVisible();
	expect(file().queryByText(/no longer changed/)).not.toBeInTheDocument();
	expect(notice()).not.toBeInTheDocument();

	const matching = observation("a.ts");
	if (matching.kind !== "text") throw new Error("Expected text fixture");
	short = { ...matching, comparison: next, baseline: { kind: "commit", oid: next.base } };
	await user.click(refresh());
	await loaded();
	expect(file().queryByRole("alert")).not.toBeInTheDocument();
	expect(file().getByText(new RegExp(`Baseline: ${next.base}`))).toBeInTheDocument();
	await waitFor(() => expect(refresh()).toBeEnabled());

	facts = fixture();
	delete facts.nodes["a.ts"];
	const root = facts.nodes["."];
	if (!root) throw new Error("Missing root fixture");
	root.children = root.children.filter((path) => path !== "a.ts");
	const readCount = events.length;
	await user.click(refresh());
	expect(await screen.findByText("This path is absent from the accepted commit comparison.")).toBeVisible();
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(events.slice(readCount)).toEqual(["analysis"]);
	expect(window.location.href).toBe(address);
});
