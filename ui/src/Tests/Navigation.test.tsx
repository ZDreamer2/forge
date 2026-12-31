// @vitest-environment jsdom
import type { AnalysisWireNode, WorkspaceAnalysis, WorkspaceIdentity } from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { fileHandler, fileObservation, reviewContextHandlers, workspaceSummariesHandler } from "../Lib/Testing/Testing";

vi.mock(
	"../Components/WorkspaceShell/Components/ChangesReview/Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer",
	async () => (await import("../Lib/Testing/Testing")).rendererBoundary(),
);

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});
const identity: WorkspaceIdentity = {
	workspace: { name: "Navigation workspace", root: "/fixture" },
	repositories: [
		{ path: ".", status: "available", gitRoot: "/fixture" },
		{ path: "repos/empty", status: "available", gitRoot: "/fixture/repos/empty" },
		{ path: "missing", status: "missing" },
	],
};
const special = 'src/space Ю # % ? \\ "quoted".ts';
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
function fixture(
	paths = ["src/a.ts", "src/b.ts", special, "123", "true", '"quoted"', "__proto__"],
	lowPaths: string[] = [],
): WorkspaceAnalysis {
	const nodes: Record<string, AnalysisWireNode> = Object.create(null);
	nodes["."] = node(".");
	for (const path of paths) {
		const parts = path.split("/");
		let parent = ".";
		for (let i = 1; i <= parts.length; i++) {
			const key = parts.slice(0, i).join("/");
			if (!Object.hasOwn(nodes, key)) {
				nodes[key] = node(key);
				nodes[parent]?.children.push(key);
			}
			parent = key;
		}
		nodes[path] = node(path, {
			kind: "modified",
			repo: path.startsWith("repos/empty/") ? "repos/empty" : ".",
			statistics: { added: 1, removed: 0, binary: false },
			effectiveEmphasis: { value: lowPaths.includes(path) ? "deemphasized" : "normal" },
		});
	}
	nodes["."].rawTotals = { added: paths.length, removed: 0 };
	return { root: ".", nodes, handlers: {}, codebases: {}, guidance: { workspace: [], codebases: {} } };
}
function observe(path?: string) {
	window.history.replaceState({}, "", path === undefined ? "/" : `/?${new URLSearchParams({ path })}`);
	const user = userEvent.setup();
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return user;
}
function serve(analysis = fixture()) {
	return suite.createHttpScenario(
		...reviewContextHandlers(),
		fileHandler(analysis),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
	);
}
function selectedPath() {
	return new URL(window.location.href).searchParams.get("path");
}
function details() {
	return within(screen.getByRole("region", { name: "Selection details" }));
}

it.each([".", "src", "src/a.ts", "repos/empty", "missing", special, "123", "true", '"quoted"', "__proto__"])(
	"loads literal direct selection %s",
	async (path) => {
		serve();
		observe(path);
		await screen.findByRole("region", { name: "Selection details" });
		if (path === "repos/empty" || path === "missing")
			expect(screen.queryByRole("button", { name: `Select ${path}` })).not.toBeInTheDocument();
		else expect(screen.getByRole("button", { name: `Select ${path}`, pressed: true })).toBeInTheDocument();
		expect(selectedPath()).toBe(path);
		expect(details().getByRole("heading", { name: path })).toBeInTheDocument();
	},
);

it("separates disclosure, toggling, silent Ctrl+Click copying and history", async () => {
	const analysis = fixture([
		"src/a.ts",
		"src/b.ts",
		"repos/empty/deep/child.ts",
		"repos/empty/sibling.ts",
		"repos/filtered/hidden.ts",
		"unrelated/child.ts",
	]);
	const hidden = analysis.nodes["repos/filtered/hidden.ts"];
	if (!hidden) throw new Error("Missing filtered fixture node");
	hidden.effectiveEmphasis = { value: "hidden" };
	serve(analysis);
	const user = observe();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	await screen.findByRole("button", { name: "Select src/a.ts" });
	await user.click(screen.getByRole("button", { name: "Select src/a.ts" }));
	expect(selectedPath()).toBe("src/a.ts");
	await user.click(screen.getByRole("button", { name: "Collapse src" }));
	expect(selectedPath()).toBe("src/a.ts");
	await user.click(screen.getByRole("button", { name: "Expand src" }));
	await user.click(screen.getByRole("button", { name: "Collapse unrelated" }));
	await user.click(screen.getByRole("button", { name: "Collapse repos/empty/deep" }));
	await user.click(screen.getByRole("button", { name: "Collapse repos/empty" }));
	await user.click(screen.getByRole("button", { name: "Collapse repos" }));
	expect(
		screen.getByRole("img", { name: "Shown changes: 2 changed files, 0 removed lines, 2 added lines" }),
	).toBeInTheDocument();
	const historyLength = window.history.length;
	await user.keyboard("{Control>}");
	await user.click(screen.getByRole("button", { name: "Expand repos" }));
	await user.keyboard("{/Control}");
	expect(screen.getByRole("button", { name: "Select repos/empty/deep/child.ts" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select repos/filtered" })).not.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand unrelated" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Collapse src" })).toBeInTheDocument();
	expect(
		screen.getByRole("img", { name: "Shown changes: 4 changed files, 0 removed lines, 4 added lines" }),
	).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Collapse repos/empty/deep" }));
	await user.keyboard("{Control>}");
	await user.click(screen.getByRole("button", { name: "Collapse repos" }));
	await user.keyboard("{/Control}");
	expect(screen.getByRole("button", { name: "Select repos/empty/deep/child.ts" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select src/a.ts", pressed: true })).toBeInTheDocument();
	expect(selectedPath()).toBe("src/a.ts");
	expect(window.history.length).toBe(historyLength);
	expect(copy).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: "None" }));
	expect(screen.getByRole("button", { name: "Expand repos/filtered" })).toBeInTheDocument();
	await user.keyboard("{Control>}");
	await user.click(screen.getByRole("button", { name: "Select src/a.ts" }));
	await user.keyboard("{/Control}");
	expect(screen.queryByText(/^Copied:/)).not.toBeInTheDocument();
	expect(copy).toHaveBeenCalledWith("src/a.ts");
	expect(selectedPath()).toBe("src/a.ts");
	copy.mockRejectedValueOnce(new Error("denied"));
	await user.keyboard("{Control>}");
	await user.click(screen.getByRole("button", { name: "Select ." }));
	await user.keyboard("{/Control}");
	expect(await screen.findByText(/Could not copy path/)).toBeInTheDocument();
	expect(copy).toHaveBeenLastCalledWith(".");
	await user.click(screen.getByRole("button", { name: "Select src/b.ts" }));
	await act(async () => window.history.back());
	await waitFor(() => expect(selectedPath()).toBe("."));
	expect(await screen.findByRole("button", { name: "Select .", pressed: true })).toBeInTheDocument();
	await act(async () => window.history.forward());
	await screen.findByRole("button", { name: "Select src/b.ts", pressed: true });
	await user.click(screen.getByRole("button", { name: "Select src/b.ts" }));
	expect(selectedPath()).toBeNull();
});

it.each([
	"?path=",
	"?path=/absolute",
	"?path=src//a",
	"?path=../a",
	"?path=src/./a",
	"?path=a&path=b",
	"?path=%E0%A4%A",
	"?path=C%3A%5Cabsolute",
])("retains invalid address %s with explanatory pane recovery", async (search) => {
	serve();
	window.history.replaceState({}, "", `/${search}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	expect(await screen.findByText(/Invalid comparison or selection address/)).toBeInTheDocument();
	expect(new URL(window.location.href).searchParams.has("path")).toBe(true);
});

it("keeps current interactions through pending refresh, failure, and successful branch reconciliation", async () => {
	const network = serve();
	const user = observe("src/a.ts");
	await screen.findByRole("button", { name: "Select src/a.ts" });
	await screen.findByRole("heading", { name: "src/a.ts" });
	await user.click(screen.getByRole("button", { name: "Collapse src" }));
	const pending = network.deferResponse();
	network.use(http.get("http://localhost/api/changes/analysis", ({ request }) => pending.handle(request)));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(pending.request).toBeDefined());
	await user.click(screen.getByRole("button", { name: "Code" }));
	await act(async () => pending.release(new Response("failed", { status: 503 })));
	expect(await screen.findByRole("alert")).toHaveTextContent("Change summary is stale");
	expect(selectedPath()).toBe("src/a.ts");
	expect(screen.getByRole("button", { name: "Code" })).toHaveAttribute("aria-pressed", "false");
	expect(screen.queryByRole("button", { name: "Select src" })).not.toBeInTheDocument();
	const retry = network.deferResponse();
	network.use(http.get("http://localhost/api/changes/analysis", ({ request }) => retry.handle(request)));
	await user.click(screen.getByRole("button", { name: "Retry changes" }));
	await waitFor(() => expect(retry.request).toBeDefined());
	await user.click(screen.getByRole("button", { name: "Code" }));
	await act(async () =>
		retry.release(Response.json(fixture(["src/a.ts", "src/b.ts", "new/child.ts", "low/child.ts"], ["low/child.ts"]))),
	);
	expect(await screen.findByRole("button", { name: "Select new/child.ts" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand src" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select src/a.ts" })).not.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand low" })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Select new" }));
	await act(async () => window.history.back());
	await screen.findByRole("button", { name: "Select src/a.ts", pressed: true });
	expect(screen.getByRole("button", { name: "Expand low" })).toBeInTheDocument();
	expect(selectedPath()).toBe("src/a.ts");
	await user.click(screen.getByRole("button", { name: "Expand low" }));
	network.use(http.get("http://localhost/api/changes/analysis", () => Response.json(fixture(["src/a.ts"]))));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByText(/^\d+ of 1$/);
	network.use(
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json(fixture(["src/a.ts", "low/child.ts"], ["low/child.ts"])),
		),
	);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByText(/^\d+ of 2$/);
	expect(screen.getByRole("button", { name: "Expand low" })).toBeInTheDocument();
});

it("keeps filtered selection metadata and preserves disappearing paths for recovery", async () => {
	const network = serve();
	const user = observe("src/a.ts");
	await screen.findByRole("button", { name: "Select src/a.ts", pressed: true });
	await user.click(screen.getByRole("button", { name: "Code" }));
	expect(details().getByText(/outside the current filters/i)).toBeInTheDocument();
	expect(details().getByRole("heading", { name: "src/a.ts" })).toBeInTheDocument();
	const workspace = network.deferResponse();
	const changes = network.deferResponse();
	network.use(
		http.get("http://localhost/api/workspace", ({ request }) => workspace.handle(request)),
		http.get("http://localhost/api/changes/analysis", ({ request }) => changes.handle(request)),
	);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => {
		expect(workspace.request).toBeDefined();
		expect(changes.request).toBeDefined();
	});
	await act(async () => changes.release(Response.json(fixture([]))));
	await screen.findByText(/^\d+ of 0$/);
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeDisabled();
	expect(selectedPath()).toBe("src/a.ts");
	expect(screen.getByText(/This entry is unavailable in the requested comparison/)).toBeInTheDocument();

	await act(async () => workspace.release(new Response("failed", { status: 503 })));
	expect(await screen.findByRole("alert")).toHaveTextContent("Workspace identity is stale");
	expect(selectedPath()).toBe("src/a.ts");
	const retry = network.deferResponse();
	network.use(http.get("http://localhost/api/workspace", ({ request }) => retry.handle(request)));
	await user.click(screen.getByRole("button", { name: "Retry workspace" }));
	await waitFor(() => expect(retry.request).toBeDefined());
	expect(selectedPath()).toBe("src/a.ts");
	await act(async () => retry.release(Response.json(identity)));
	expect(await screen.findByText(/This entry is unavailable in the requested comparison/)).toBeInTheDocument();
	expect(selectedPath()).toBe("src/a.ts");
});

it("preserves a repository address while Refresh adds and removes its first and last matching change", async () => {
	const network = serve(fixture([]));
	const user = observe("repos/empty");
	await screen.findByRole("region", { name: "Selection details" });
	expect(details().getByRole("heading", { name: "repos/empty" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select repos/empty" })).not.toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select ." })).not.toBeInTheDocument();
	network.use(http.get("http://localhost/api/changes/analysis", () => Response.json(fixture(["repos/new.ts"]))));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByText(/^\d+ of 1$/);
	expect(details().getByRole("heading", { name: "repos/empty" })).toBeInTheDocument();
	expect(selectedPath()).toBe("repos/empty");
	await user.click(screen.getByRole("button", { name: "Collapse ." }));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(screen.getByRole("button", { name: "Expand ." })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Expand ." }));
	expect(screen.getByRole("button", { name: "Select repos/new.ts" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select repos/empty" })).not.toBeInTheDocument();

	network.use(
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json(fixture(["repos/new.ts", "repos/empty/child.ts"])),
		),
	);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByRole("button", { name: "Select repos/empty/child.ts" });
	expect(screen.getByRole("button", { name: "Select repos/empty", pressed: true })).toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "Changed files" })).getByRole("img", {
			name: "repos/empty visible subtree: 1 changed files, 0 removed lines, 1 added lines",
		}),
	).toBeInTheDocument();
	expect(selectedPath()).toBe("repos/empty");

	network.use(http.get("http://localhost/api/changes/analysis", () => Response.json(fixture(["repos/new.ts"]))));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByText(/^\d+ of 1$/);
	expect(screen.queryByRole("button", { name: "Select repos/empty" })).not.toBeInTheDocument();
	expect(details().getByRole("heading", { name: "repos/empty" })).toBeInTheDocument();
	expect(selectedPath()).toBe("repos/empty");

	network.use(http.get("http://localhost/api/changes/analysis", () => Response.json(fixture([]))));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByText(/^\d+ of 0$/);
	expect(screen.queryByRole("button", { name: "Select repos/empty" })).not.toBeInTheDocument();
	expect(details().getByRole("heading", { name: "repos/empty" })).toBeVisible();
	expect(selectedPath()).toBe("repos/empty");
});

it("selects an unchanged registered guide root through Context without clearing it or adding a tree row", async () => {
	const facts = fixture();
	const workspace = {
		id: "workspace",
		name: "Navigation workspace",
		root: ".",
		guidance: "docs/forge/workspace",
		source: "workspace" as const,
	};
	const guide = {
		id: "codebase:unchanged",
		name: "unchanged",
		root: "untouched",
		guidance: "guides/untouched",
		source: "workspace-parent" as const,
	};
	facts.guidance = {
		workspace: [guide, workspace],
		codebases: { untouched: [workspace, { ...guide, source: "project-folder" }] },
	};
	serve(facts);
	const user = observe(".");
	const table = await screen.findByRole("table", { name: "Forge guidance" });
	await user.click(within(table).getByRole("button", { name: "untouched" }));
	await waitFor(() => expect(selectedPath()).toBe("untouched"));
	expect(details().getByRole("heading", { name: "untouched" })).toBeInTheDocument();
	expect(details().getByText("No changed entries in this subtree.")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select untouched" })).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "untouched" }));
	expect(selectedPath()).toBe("untouched");
	expect(details().getByText("0 of 0 files")).toBeInTheDocument();
});

it("copies header prefixes silently without navigating and reports clipboard failure", async () => {
	serve();
	const user = observe("src/a.ts");
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	await screen.findByRole("button", { name: "Copy src" });
	await user.click(screen.getByRole("button", { name: "Copy src" }));
	expect(screen.queryByText(/^Copied:/)).not.toBeInTheDocument();
	expect(copy).toHaveBeenLastCalledWith("src");
	expect(selectedPath()).toBe("src/a.ts");
	copy.mockRejectedValueOnce(new Error("denied"));
	await user.click(screen.getByRole("button", { name: "Copy src/a.ts" }));
	expect(await screen.findByText(/Could not copy path/)).toBeInTheDocument();
	expect(selectedPath()).toBe("src/a.ts");
	copy.mockRestore();
});

it("opens the ordered catalog default, retains its exact URL through Refresh and history, and restores a diagnostic deep link", async () => {
	const network = serve();
	const planA = 'plans/42-issue/09-Space Ю # % ? "quoted"/ChunkPlan.md';
	const planB = "plans/42-issue/10-Later/ChunkPlan.md";
	let entries = [{ planPath: planA, chunkNumber: "09", name: "Space" }];
	const requested: string[] = [];
	network.use(
		http.get("http://localhost/api/issues/current/chunk-plans", () =>
			Response.json({
				status: "available",
				issue: { id: "42", forgeDirectory: "plans/42-issue" },
				stale: false,
				entries,
				defaultPlanPath: entries[0]?.planPath ?? null,
			}),
		),
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			const params = new URL(request.url).searchParams;
			requested.push(params.toString());
			return Response.json({
				...fixture(),
				...(params.get("comparison") === "chunk-plan"
					? {
							comparison: { kind: "chunk-plan", planPath: params.get("planPath"), synthetic: true },
							diagnostics: [{ path: "missing.md", action: "DELETE", code: "missing", message: "Baseline is missing" }],
						}
					: {}),
			});
		}),
	);
	const user = observe();
	await screen.findByRole("button", { name: "Select src/a.ts" });
	await waitFor(() => expect(screen.getByRole("button", { name: "ChunkPlan" })).toBeEnabled());
	await user.click(screen.getByRole("button", { name: "ChunkPlan" }));
	await screen.findByText("Synthetic preview");
	expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planA);
	expect(selectedPath()).toBeNull();
	await user.click(screen.getByRole("button", { name: "Select src/a.ts" }));
	expect(selectedPath()).toBe("src/a.ts");
	entries = [{ planPath: planB, chunkNumber: "10", name: "Later" }, ...entries];
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planA);
	expect(selectedPath()).toBe("src/a.ts");
	await user.click(screen.getByRole("button", { name: "Select missing.md" }));
	expect(await details().findByText("DELETE: Baseline is missing")).toBeInTheDocument();
	expect(selectedPath()).toBe("missing.md");
	await user.click(screen.getByRole("button", { name: "ChunkPlan" }));
	await waitFor(() => expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planB));
	expect(selectedPath()).toBeNull();
	await user.click(screen.getByRole("button", { name: "Changes" }));
	await waitFor(() => expect(new URL(window.location.href).searchParams.get("comparison")).toBeNull());
	await act(async () => window.history.back());
	await waitFor(() => expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planB));
	await screen.findByText("Synthetic preview");
	expect(requested.some((query) => new URLSearchParams(query).get("planPath") === planA)).toBe(true);
});

it.each([
	"?comparison=gitlab-mr&repo=app&mr=042",
	"?comparison=gitlab-mr&repo=.&mr=9007199254740992",
	"?comparison=gitlab-mr&repo=app&repo=.&mr=42",
	"?comparison=gitlab-mr&repo=app&mr=42&mr=43",
	"?comparison=gitlab-mr&repo=app&mr=42&planPath=ChunkPlan.md",
	"?comparison=gitlab-mr&repo=app%2F..&mr=42",
	"?comparison=gitlab-mr&repo=.&mr=42&path=%FF",

	"?comparison=chunk-plan",
	"?comparison=working-changes&planPath=a/ChunkPlan.md",
	"?comparison=chunk-plan&comparison=working-changes&planPath=a/ChunkPlan.md",
	"?comparison=git-commits&repo=.&mode=single",
	"?comparison=git-commits&repo=.&mode=range&base=HEAD&head=HEAD&commit=HEAD",
	"?comparison=git-commits&repo=.&mode=range&base=HEAD&base=main&head=HEAD",
	"?comparison=git-commits&repo=.&mode=single&commit=HEAD%5E%40",
	"?comparison=git-commits&repo=.&mode=single&commit=%FF",
	"?comparison=git-commits&repo=.&mode=single&commit=HEAD&unexpected=1",
	"?comparison=git-commits&repo=bad%2F..&mode=single&commit=HEAD",
	`?comparison=git-commits&repo=.&mode=single&commit=${encodeURIComponent("界".repeat(342))}`,
])("keeps invalid comparison %s without a fallback request", async (search) => {
	const network = serve();
	let calls = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", () => {
			calls++;
			return Response.json(fixture());
		}),
	);
	window.history.replaceState({}, "", `/${search}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	expect(await screen.findByText(/Invalid comparison or selection address/)).toBeInTheDocument();
	expect(calls).toBe(0);
	expect(new URL(window.location.href).searchParams.getAll("comparison")).toEqual(
		new URLSearchParams(search).getAll("comparison"),
	);
});

it("retains an outside-catalog ChunkPlan deep link through initial failure, Retry and an accepted current-issue reload", async () => {
	const network = serve();
	const planPath = "plans/another-issue/02-Outside/ChunkPlan.md";
	let failed = true;
	let currentIssue = "plans/42-Current";
	const context = () => ({
		status: "selected" as const,
		issue: { id: null, forgeDirectory: currentIssue },
		stale: false,
	});
	let calls = 0;
	network.use(
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			const query = new URL(request.url).searchParams;
			expect(query.get("comparison")).toBe("chunk-plan");
			expect(query.get("planPath")).toBe(planPath);
			calls++;
			return failed
				? new Response(null, { status: 503 })
				: Response.json({ ...fixture(), comparison: { kind: "chunk-plan", planPath, synthetic: true } });
		}),
		workspaceSummariesHandler(context),
		http.get("http://localhost/api/issues/current", () => Response.json(context())),
		http.get("http://localhost/api/issues/current/chunk-plans", () =>
			Response.json({
				status: "available",
				issue: { id: null, forgeDirectory: currentIssue },
				stale: false,
				entries: [],
				defaultPlanPath: null,
			}),
		),
	);
	window.history.replaceState(
		{},
		"",
		`/?${new URLSearchParams({ comparison: "chunk-plan", planPath, path: "src/a.ts" })}`,
	);
	const user = userEvent.setup();
	const mounted = render(<App queryClient={suite.createQueryClient()} env="test" />);
	expect(await screen.findByRole("button", { name: "Retry changes" })).toBeEnabled();
	const views = within(screen.getByRole("navigation", { name: "Workspace views" }));
	expect(views.getByRole("button", { name: "ChunkPlan", current: "page" })).toBeDisabled();
	expect(views.getByTitle(planPath)).toHaveTextContent("another-issue / 02-Outside");
	expect(selectedPath()).toBe("src/a.ts");
	failed = false;
	await user.click(screen.getByRole("button", { name: "Retry changes" }));
	await screen.findByRole("heading", { name: "src/a.ts" });
	expect(calls).toBe(2);
	currentIssue = "plans/99-New";
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("status", { name: "Current issue" })).toHaveTextContent(currentIssue));
	expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planPath);
	expect(selectedPath()).toBe("src/a.ts");
	expect(views.getByTitle(planPath)).toHaveTextContent("another-issue / 02-Outside");
	mounted.unmount();
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("heading", { name: "src/a.ts" });
	expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planPath);
});

it.each(["repos/empty", "untouched"])(
	"shows a refusal before canonical context for %s while a valid sibling remains reviewable",
	async (refusedPath) => {
		const facts = fixture(["src/a.ts"]);
		facts.guidance.workspace = [
			{
				id: "codebase:untouched",
				name: "Untouched",
				root: "untouched",
				guidance: "guides/untouched",
				source: "workspace-parent",
			},
		];
		facts.diagnostics = [
			{ path: refusedPath, action: "UPDATE", code: "unsupported", message: "Baseline is not an ordinary file" },
		];
		const planPath = "plans/42/09-Preview/ChunkPlan.md";
		facts.comparison = { kind: "chunk-plan", planPath, synthetic: true };
		serve(facts);
		window.history.replaceState(
			{},
			"",
			`/?${new URLSearchParams({ comparison: "chunk-plan", planPath, path: refusedPath })}`,
		);
		render(<App queryClient={suite.createQueryClient()} env="test" />);
		await screen.findByRole("region", { name: "Selection details" });
		expect(details().getByText("UPDATE: Baseline is not an ordinary file")).toBeInTheDocument();
		expect(details().queryByRole("region", { name: "Matching subtree summary" })).not.toBeInTheDocument();
		expect(details().queryByRole("table", { name: "Forge guidance" })).not.toBeInTheDocument();
		expect(details().getByRole("heading", { name: refusedPath })).toBeInTheDocument();
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Select src/a.ts" }));
		expect(await details().findByRole("region", { name: "File diff" })).toBeInTheDocument();
		expect(selectedPath()).toBe("src/a.ts");
	},
);

it("keeps folder counters and divider width across views and history when browser storage is blocked", async () => {
	serve().use(
		http.get("http://localhost/api/issues/current/documents", () =>
			Response.json({ status: "none", issue: null, documents: null, stale: false }),
		),
	);
	const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new Error("blocked");
	});
	const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new Error("blocked");
	});
	try {
		const planPath = "plans/42/09-Preview/ChunkPlan.md";
		window.history.replaceState({}, "", `/?${new URLSearchParams({ comparison: "chunk-plan", planPath })}`);
		render(<App queryClient={suite.createQueryClient()} env="test" />);
		const user = userEvent.setup();
		await screen.findByRole("button", { name: "Select src/a.ts" });
		await user.click(screen.getByRole("button", { name: "Show folder counters" }));
		expect(screen.getByRole("button", { name: "Show folder counters" })).toHaveAttribute("aria-pressed", "true");
		await user.click(screen.getByRole("button", { name: "Changes" }));
		await waitFor(() => expect(new URL(window.location.href).searchParams.get("comparison")).toBeNull());
		expect(screen.getByRole("button", { name: "Show folder counters" })).toHaveAttribute("aria-pressed", "true");
		await act(async () => window.history.back());
		await waitFor(() => expect(new URL(window.location.href).searchParams.get("planPath")).toBe(planPath));
		expect(screen.getByRole("button", { name: "Show folder counters" })).toHaveAttribute("aria-pressed", "true");
		const divider = () => screen.getByRole("separator", { name: "Resize changes sidebar" });
		const initial = divider().getAttribute("aria-valuenow");
		divider().focus();
		await user.keyboard("{ArrowLeft}");
		const adjusted = divider().getAttribute("aria-valuenow");
		expect(adjusted).not.toBe(initial);
		await user.click(screen.getByRole("button", { name: "Issue" }));
		await screen.findByText(/Choose an issue in the workspace header/);
		await user.click(screen.getByRole("button", { name: "Changes" }));
		expect(await screen.findByRole("button", { name: "Show folder counters" })).toHaveAttribute("aria-pressed", "true");
		expect(divider()).toHaveAttribute("aria-valuenow", adjusted);
	} finally {
		get.mockRestore();
		set.mockRestore();
	}
});

const mrLink = "https://gitlab.example.com/team/project/-/merge_requests/42";
const mrSelection = { kind: "gitlab-mr" as const, repository: "repos/empty", iid: 42 };
const mrPin = { ...mrSelection, versionId: 3, base: "fixture-baseline", head: "saved-head" };
const literalGitPath = 'C:\\space Ю # % ? "quoted".ts';
const mrAddress = { comparison: "gitlab-mr", repo: mrSelection.repository, mr: "42" };

async function openMrDialog(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "More comparisons" }));
	await user.click(await screen.findByRole("button", { name: "Merge request" }));
	return within(await screen.findByRole("dialog", { name: "Open merge request" }));
}

it("resolves a pasted MR diffs link, preserves it across failed analysis, and navigates exact MR history", async () => {
	const network = serve();
	const editLink = `${mrLink}/edit/`;
	const diffsLink = `${mrLink}/diffs`;
	const facts = { ...fixture([literalGitPath]), comparison: mrPin };
	let resolutions = 0;
	let analyses = 0;
	network.use(
		http.get("http://localhost/api/changes/gitlab-mr/resolve", ({ request }) => {
			expect(new URL(request.url).searchParams.get("url")).toBe(resolutions === 0 ? editLink : diffsLink);
			return ++resolutions === 1 ? new Response("private failure detail", { status: 503 }) : Response.json(mrSelection);
		}),
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			const params = new URL(request.url).searchParams;
			if (!params.has("comparison")) return Response.json(fixture());
			expect(Object.fromEntries(params)).toEqual(mrAddress);
			return ++analyses === 1 ? new Response(null, { status: 503 }) : Response.json(facts);
		}),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const params = new URL(request.url).searchParams;
			if (!params.has("comparison")) return Response.json({ kind: "not_changed", codebases: {} });
			expect(Object.fromEntries(params)).toEqual({ ...mrAddress, path: literalGitPath, context: "3" });
			return Response.json({ kind: "not_changed", codebases: {}, comparison: mrPin });
		}),
	);
	const user = observe("src/a.ts");
	await screen.findByRole("heading", { name: "src/a.ts" });
	const trigger = () => screen.getByRole("button", { name: "More comparisons" });
	const originalTrigger = trigger();
	const originalTree = screen.getByTestId("changes-scroll");
	const dialog = await openMrDialog(user);
	const field = dialog.getByRole("textbox", { name: "GitLab MR link" });
	await waitFor(() => expect(field).toHaveFocus());
	await user.paste("bad link");
	await user.keyboard("{Enter}");
	expect(dialog.getByRole("alert")).toHaveTextContent("Paste the HTTPS link");
	expect(resolutions).toBe(0);
	await user.clear(field);
	await user.paste(`${diffsLink}#note_1`);
	await user.keyboard("{Enter}");
	expect(dialog.getByRole("alert")).toHaveTextContent("Remove any query or fragment");
	expect(resolutions).toBe(0);
	await user.clear(field);
	await user.paste(editLink);
	await user.keyboard("{Enter}");
	expect(await dialog.findByRole("alert")).toHaveTextContent("This merge request is unavailable");
	expect(dialog.queryByText("private failure detail")).not.toBeInTheDocument();
	expect(field).toHaveValue(editLink);
	expect(selectedPath()).toBe("src/a.ts");
	await user.clear(field);
	await user.paste(diffsLink);
	await user.click(dialog.getByRole("button", { name: "Open MR" }));

	const retry = await screen.findByRole("button", { name: "Retry changes" });
	expect(Object.fromEntries(new URL(window.location.href).searchParams)).toEqual(mrAddress);
	expect(trigger()).toBe(originalTrigger);
	expect(originalTree).not.toBeInTheDocument();
	expect(trigger()).toHaveAttribute("aria-current", "page");
	expect(screen.getByRole("navigation", { name: "Workspace views" })).toHaveTextContent(/MR repos\/empty\s*!42/);
	expect(trigger()).toHaveFocus();
	const reopened = await openMrDialog(user);
	expect(reopened.getByRole("textbox", { name: "GitLab MR link" })).toHaveValue(diffsLink);
	await user.keyboard("{Escape}");
	await waitFor(() => expect(trigger()).toHaveFocus());
	const cancelled = await openMrDialog(user);
	await user.click(cancelled.getByRole("button", { name: "Cancel" }));
	expect(trigger()).toHaveFocus();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	await user.click(retry);
	await user.click(await screen.findByRole("button", { name: `Select ${literalGitPath}` }));
	await screen.findByRole("region", { name: "File diff" });
	expect(selectedPath()).toBe(literalGitPath);
	await act(async () => window.history.back());
	await waitFor(() => expect(selectedPath()).toBeNull());
	await act(async () => window.history.forward());
	await screen.findByRole("heading", { name: literalGitPath });
	expect(selectedPath()).toBe(literalGitPath);
	await user.click(screen.getByRole("button", { name: "Changes" }));
	await screen.findByRole("button", { name: "Select src/a.ts", pressed: true });
	expect(selectedPath()).toBe("src/a.ts");
	expect(resolutions).toBe(2);
	expect(analyses).toBe(2);
});

it("opens a literal MR deep link directly without resolving or restoring a pasted link", async () => {
	const facts = { ...fixture([literalGitPath]), comparison: { ...mrPin, repository: "." } };
	const network = serve(facts);
	const entry = facts.nodes[literalGitPath];
	if (!entry) throw new Error("Missing literal path");
	network.use(
		http.get("http://localhost/api/changes/file", ({ request }) => {
			expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
				...mrAddress,
				repo: ".",
				path: literalGitPath,
				context: "3",
			});
			return Response.json({ ...fileObservation(entry, facts), comparison: facts.comparison });
		}),
	);
	window.history.replaceState({}, "", `/?${new URLSearchParams({ ...mrAddress, repo: ".", path: literalGitPath })}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	expect(await screen.findByLabelText("Rendered diff text")).toHaveTextContent(literalGitPath);
	const dialog = await openMrDialog(userEvent.setup());
	expect(dialog.getByRole("textbox", { name: "GitLab MR link" })).toHaveValue("");
});

it("dismisses a pending resolver on same-source history and ignores its result after reopening", async () => {
	serve();
	const user = observe();
	const changes = await screen.findByRole("button", { name: "Changes" });
	await user.click(await screen.findByRole("button", { name: "Select src/a.ts" }));
	const pending = suite.defer<Response>({
		label: "obsolete MR resolution",
		unfinished: { type: "resolve", value: Response.json(mrSelection) },
	});
	const interceptedFetch = globalThis.fetch;
	let signal: AbortSignal | undefined;
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
		if (new URL(String(input)).pathname.endsWith("/gitlab-mr/resolve")) {
			signal = init?.signal ?? undefined;
			return pending.promise;
		}
		return interceptedFetch(input, init);
	});
	try {
		const dialog = await openMrDialog(user);
		await user.type(dialog.getByRole("textbox", { name: "GitLab MR link" }), mrLink);
		await user.keyboard("{Enter}");
		expect(await dialog.findByText("Resolving merge request…")).toBeVisible();
		expect(signal?.aborted).toBe(false);
		await act(async () => window.history.back());
		await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
		expect(signal?.aborted).toBe(true);
		expect(selectedPath()).toBeNull();
		const reopened = await openMrDialog(user);
		await act(async () => pending.resolve(Response.json(mrSelection)));
		expect(reopened.getByRole("textbox", { name: "GitLab MR link" })).toHaveValue("");
		expect(window.location.search).toBe("");
		expect(changes).toHaveAttribute("aria-current", "page");
	} finally {
		fetch.mockRestore();
	}
});

it("opens only eligible commit repositories, keeps mode drafts and retries the requested range in place", async () => {
	const network = serve();
	const workspace = network.deferResponse();
	const requests: Record<string, string>[] = [];
	const range = {
		comparison: "git-commits",
		repo: "repos/empty",
		mode: "range",
		base: "main@{yesterday: noon}",
		head: "HEAD^{/fix..this}",
	};
	let available = false;
	network.use(
		http.get("http://localhost/api/workspace", ({ request }) => workspace.handle(request)),
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			const search = Object.fromEntries(new URL(request.url).searchParams);
			if (!search.comparison) return Response.json(fixture());
			requests.push(search);
			return available
				? Response.json(fixture([]))
				: Response.json(
						{ error: { code: "comparison_unavailable", message: "private operational detail" } },
						{ status: 503 },
					);
		}),
	);
	const user = observe("src/a.ts");
	await screen.findByRole("heading", { name: "src/a.ts" });
	const picker = screen.getByRole("button", { name: "More comparisons" });
	async function open() {
		await user.click(picker);
		await user.click(await screen.findByRole("button", { name: "Commits" }));
		return within(await screen.findByRole("dialog", { name: "Compare commits" }));
	}
	const dialog = await open();
	const commit = dialog.getByRole("textbox", { name: "Commit" });
	const repository = dialog.getByRole("combobox", { name: "Repository" });
	expect(repository).toBeDisabled();
	expect(dialog.getByText("Loading repositories…")).toBeVisible();
	await user.type(commit, "HEAD~2");
	await act(async () =>
		workspace.release(Response.json({ ...identity, repositories: [...identity.repositories].reverse() })),
	);
	await waitFor(() => expect(repository).toHaveValue("."));
	expect(commit).toHaveValue("HEAD~2");
	expect(dialog.getAllByRole("option").map((option) => option.textContent)).toEqual(["repos/empty", "."]);
	await user.selectOptions(repository, "repos/empty");
	await user.click(dialog.getByText("Range", { exact: true }));
	const base = dialog.getByRole("textbox", { name: "Base" });
	const head = dialog.getByRole("textbox", { name: "Head" });
	await user.type(base, "HEAD..main");
	await user.click(dialog.getByRole("button", { name: "Open comparison" }));
	expect(base).toHaveFocus();
	expect(dialog.getByText("Enter a single Git revision.")).toBeVisible();
	expect(dialog.getByText("Enter a Git revision.")).toBeVisible();
	expect(selectedPath()).toBe("src/a.ts");
	expect(requests).toEqual([]);

	await user.clear(base);
	await user.paste(`  ${range.base}  `);
	await user.click(head);
	await user.paste(range.head);
	await user.click(dialog.getByText("Single commit", { exact: true }));
	expect(dialog.getByRole("textbox", { name: "Commit" })).toHaveValue("HEAD~2");
	await user.click(dialog.getByText("Range", { exact: true }));
	expect(dialog.getByRole("textbox", { name: "Head" })).toHaveValue(range.head);
	expect(repository).toHaveValue(range.repo);
	await user.click(dialog.getByRole("button", { name: "Open comparison" }));

	expect(await screen.findByText(/If Git objects are missing/)).toHaveTextContent(`${range.base} → ${range.head}`);
	expect(picker).toHaveAttribute("aria-current", "page");
	expect(screen.getByRole("navigation", { name: "Workspace views" })).toHaveTextContent(
		`Commits · ${range.repo} · ${range.base} → ${range.head}`,
	);
	expect(screen.queryByText(/private operational detail/)).not.toBeInTheDocument();
	expect(requests).toEqual([range]);
	expect(selectedPath()).toBeNull();
	const address = window.location.href;

	const reopened = await open();
	expect(reopened.getByRole("combobox", { name: "Repository" })).toHaveValue(range.repo);
	expect(reopened.getByRole("textbox", { name: "Base" })).toHaveValue(range.base);
	await user.clear(reopened.getByRole("textbox", { name: "Head" }));
	await user.click(reopened.getByRole("button", { name: "Cancel" }));
	expect(window.location.href).toBe(address);
	expect(requests).toEqual([range]);

	available = true;
	await user.click(screen.getByRole("button", { name: "Retry changes" }));
	expect(await details().findByText("There are no changed entries in this commit comparison.")).toBeVisible();
	expect(requests).toEqual([range, range]);
	expect(window.location.href).toBe(address);
});

it("restores a literal Range address through file navigation, history and reload", async () => {
	const facts = {
		...fixture(),
		comparison: { kind: "git-commits", repository: ".", base: "base-oid", head: "head-oid" },
	} satisfies WorkspaceAnalysis;
	const network = serve(facts);
	const range = { comparison: "git-commits", repo: ".", mode: "range", base: "0123", head: ":/fix: café .. #" };
	const literalPath = `C:${special}`;
	const observed: Record<string, string>[] = [];
	const historical = { ...fixture([literalPath, "src/b.ts"]), comparison: facts.comparison };
	network.use(
		http.get("http://localhost/api/changes/analysis", () => Response.json(historical)),
		http.get("http://localhost/api/changes/file", ({ request }) => {
			const params = Object.fromEntries(new URL(request.url).searchParams);
			observed.push(params);
			return Response.json({ kind: "not_changed", comparison: facts.comparison, codebases: {} });
		}),
	);
	window.history.replaceState({}, "", `/?${new URLSearchParams({ ...range, path: literalPath })}`);
	const original = window.location.href;
	const mounted = render(<App queryClient={suite.createQueryClient()} env="test" />);
	const user = userEvent.setup();
	await screen.findByRole("heading", { name: literalPath });
	await details().findByText(/This entry is no longer changed/);
	expect(observed).toEqual([{ ...range, path: literalPath, context: "3" }]);
	await user.click(screen.getByRole("button", { name: "Select src/b.ts" }));
	await screen.findByRole("heading", { name: "src/b.ts" });
	await act(async () => window.history.back());
	await screen.findByRole("heading", { name: literalPath });
	expect(window.location.href).toBe(original);
	await act(async () => window.history.forward());
	await screen.findByRole("heading", { name: "src/b.ts" });
	await act(async () => window.history.back());
	await screen.findByRole("heading", { name: literalPath });
	mounted.unmount();
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("heading", { name: literalPath });
	expect(window.location.href).toBe(original);
});

it("retains a failed commit draft when its repository is missing and accepts an eligible replacement", async () => {
	const network = serve();
	const eligible = { ...identity, repositories: identity.repositories.filter(({ path }) => path !== ".") };
	const unavailable = { comparison: "git-commits", repo: "missing", mode: "single", commit: "topic~1" };
	const requests: Record<string, string>[] = [];
	network.use(
		http.get("http://localhost/api/workspace", () => Response.json(eligible)),
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			const search = Object.fromEntries(new URL(request.url).searchParams);
			requests.push(search);
			return search.repo === "missing"
				? Response.json(
						{ error: { code: "comparison_unavailable", message: "Repository unavailable" } },
						{ status: 503 },
					)
				: Response.json(fixture([]));
		}),
	);
	window.history.replaceState({}, "", `/?${new URLSearchParams(unavailable)}`);
	const user = userEvent.setup();
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByText(/If Git objects are missing/);
	const picker = screen.getByRole("button", { name: "More comparisons" });
	await user.click(picker);
	await user.click(await screen.findByRole("button", { name: "Commits" }));
	const dialog = within(await screen.findByRole("dialog", { name: "Compare commits" }));
	const repository = dialog.getByRole("combobox", { name: "Repository" });
	const open = dialog.getByRole("button", { name: "Open comparison" });
	expect(repository).toHaveValue("");
	expect(open).toBeDisabled();
	expect(dialog.getByText("Repository missing is unavailable.")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Commit" })).toHaveValue(unavailable.commit);
	await user.selectOptions(repository, "repos/empty");
	await user.click(open);
	expect(await screen.findByText("There are no changed entries in this commit comparison.")).toBeVisible();
	expect(requests).toEqual([unavailable, { ...unavailable, repo: "repos/empty" }]);
});

it("resolves a pasted GitLab commit link in Single commit mode without requiring manual repository selection", async () => {
	const sha = "0123456789abcdef0123456789abcdef01234567";
	const projectUrl = "https://gitlab.example.test/team/nested/extensions";
	const commitLink = `${projectUrl}/-/commit/${sha}?merge_request_iid=12#diff-1`;
	const network = serve();
	const pendingResolve = network.deferResponse();
	const requests: Record<string, string>[] = [];
	const resolvedUrls: string[] = [];
	let resolveMode: "defer" | "invalid" | "unavailable" | "ok" = "invalid";
	network.use(
		http.get("http://localhost/api/workspace", () =>
			Response.json({ workspace: identity.workspace, repositories: [{ path: "missing", status: "missing" }] }),
		),
		http.get("http://localhost/api/changes/git-commits/resolve", ({ request }) => {
			const url = new URL(request.url).searchParams.get("url") ?? "";
			resolvedUrls.push(url);
			if (resolveMode === "defer") return pendingResolve.handle(request);
			if (resolveMode === "invalid") {
				return Response.json({ error: { code: "invalid_request", message: "Invalid link" } }, { status: 400 });
			}
			if (resolveMode === "unavailable") {
				return Response.json(
					{ error: { code: "comparison_unavailable", message: "Unmatched repository" } },
					{ status: 503 },
				);
			}
			return Response.json({ kind: "git-commits", repository: "tools/extensions", mode: "single", commit: sha });
		}),
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			const search = Object.fromEntries(new URL(request.url).searchParams);
			if (!search.comparison) return Response.json(fixture());
			requests.push(search);
			return Response.json(fixture([]));
		}),
	);
	const user = observe("src/a.ts");
	await screen.findByRole("heading", { name: "src/a.ts" });
	const picker = screen.getByRole("button", { name: "More comparisons" });
	async function open() {
		await user.click(picker);
		await user.click(await screen.findByRole("button", { name: "Commits" }));
		return within(await screen.findByRole("dialog", { name: "Compare commits" }));
	}

	const dialog = await open();
	const repository = dialog.getByRole("combobox", { name: "Repository" });
	const commit = dialog.getByRole("textbox", { name: "Commit" });
	const submit = dialog.getByRole("button", { name: "Open comparison" });
	expect(repository).toBeDisabled();
	expect(submit).toBeDisabled();

	await user.click(commit);
	await user.paste(`${projectUrl}/-/merge_requests/12`);
	expect(submit).toBeEnabled();
	expect(dialog.getByText("Repository will be detected from the commit link.")).toBeVisible();
	await user.click(submit);
	expect(commit).toHaveFocus();
	expect(dialog.getByText(/HTTPS link to a GitLab commit/)).toBeVisible();
	expect(resolvedUrls).toEqual([]);

	await user.clear(commit);
	await user.paste(commitLink);
	await user.click(submit);
	expect(await dialog.findByText(/HTTPS link to a GitLab commit/)).toBeVisible();

	resolveMode = "unavailable";
	await user.click(submit);
	expect(await dialog.findByText(/commit link is unavailable/)).toBeVisible();

	resolveMode = "defer";
	await user.click(submit);
	expect(await dialog.findByText("Resolving commit link…")).toBeVisible();
	expect(submit).toBeDisabled();
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog", { name: "Compare commits" })).not.toBeInTheDocument());
	expect(requests).toEqual([]);

	resolveMode = "ok";
	const reopened = await open();
	const reopenedCommit = reopened.getByRole("textbox", { name: "Commit" });
	await user.click(reopenedCommit);
	await user.paste(`  ${commitLink}  `);
	await user.click(reopened.getByRole("button", { name: "Open comparison" }));

	expect(await details().findByText("There are no changed entries in this commit comparison.")).toBeVisible();
	expect(requests).toEqual([{ comparison: "git-commits", repo: "tools/extensions", mode: "single", commit: sha }]);
	expect(resolvedUrls).toEqual([commitLink, commitLink, commitLink, commitLink]);
	expect(new URLSearchParams(window.location.search).get("repo")).toBe("tools/extensions");
	expect(new URLSearchParams(window.location.search).get("commit")).toBe(sha);
});
