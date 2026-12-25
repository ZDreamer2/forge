// @vitest-environment jsdom
import type { AnalysisWireNode, WorkspaceIdentity } from "@forge/api-contract";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import {
	configurationReloadHandler,
	emptyWorkspaceAgentsHandlers,
	emptyWorkspaceSummariesHandler,
	fileHandler,
	noChunkPlansHandler,
	noCurrentIssueHandler,
	unconfiguredHubHandler,
} from "../../../Lib/Testing/Testing";
import { ForgeTheme } from "../../ForgeTheme/ForgeTheme";
import { ChangesNavigator } from "../Components/ChangesNavigator/ChangesNavigator";
import { SelectionViewer } from "../Components/SelectionViewer/SelectionViewer";
import { analyzeChanges, initialFilters } from "../Internal/changeAnalysis";
import type { WorkspaceAnalysis } from "../Internal/guidance";
import { analyzeSignals } from "../Internal/signalAnalysis";
import { WorkspaceReview } from "../WorkspaceReview";

vi.mock("../Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer", async () =>
	(await import("../../../Lib/Testing/Testing")).rendererBoundary(),
);

let client: QueryClient;
let viewportDescriptor: PropertyDescriptor | undefined;
const suite = createTestSuiteLifecycle({
	prepare() {
		client = suite.createQueryClient();
		viewportDescriptor = Object.getOwnPropertyDescriptor(window, "innerWidth");
	},
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [
		() => cleanup(),
		() => {
			vi.restoreAllMocks();
			if (viewportDescriptor) Object.defineProperty(window, "innerWidth", viewportDescriptor);
		},
	],
	runCleanup: (finish) => act(finish),
});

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
function analysis(entries: AnalysisWireNode[]): WorkspaceAnalysis {
	return {
		root: ".",
		nodes: Object.fromEntries(entries.map((entry) => [entry.path, entry])),
		codebases: {},
		guidance: { workspace: [], codebases: {} },
		handlers: {},
	};
}
const identity: WorkspaceIdentity = {
	workspace: { name: "Review", root: "/fixture" },
	repositories: [
		{ path: ".", status: "available", gitRoot: "/fixture" },
		{ path: "nested", status: "available", gitRoot: "/fixture/nested" },
		{ path: "missing", status: "missing" },
	],
};

it("deduplicates codebase boundaries beside names, removes repository badges and retains differing side guide details", async () => {
	const side = {
		path: "target",
		kind: "directory" as const,
		repository: ".",
		repositoryRoot: ".",
		codebase: "target",
		codebaseRoot: "target",
	};
	const facts = analysis([
		node(".", { children: ["target"] }),
		node("target", { base: side, current: side, children: ["target/a.ts"] }),
		node("target/a.ts", { kind: "modified" }),
	]);
	facts.codebases = {
		target: { id: "actual-id", root: "target", guidance: "guides/target" },
		old: { id: "previous-id", root: "old", guidance: "guides/old" },
	};
	const filters = initialFilters();
	const view = () => (
		<ForgeTheme env="test">
			<ChangesNavigator
				showFolderCounters={false}
				onToggleFolderCounters={() => {}}
				review={analyzeChanges(facts, undefined, filters)}
				analysis={facts}
				identity={identity}
				filters={filters}
				onFiltersChange={() => {}}
				selectedPath={undefined}
				onSelect={() => {}}
			/>
		</ForgeTheme>
	);
	const rendered = render(view());
	expect(screen.getAllByRole("button", { name: "Codebase boundary: actual-id" })).toHaveLength(1);
	expect(screen.queryByRole("button", { name: /repository boundary/ })).not.toBeInTheDocument();
	const user = userEvent.setup();
	await user.hover(screen.getByRole("button", { name: "Codebase boundary: actual-id" }));
	expect(await screen.findByRole("tooltip")).toHaveTextContent("actual-id codebaseGuide: guides/target");
	expect(screen.getByRole("tooltip")).not.toHaveTextContent("Current");
	await user.unhover(screen.getByRole("button", { name: "Codebase boundary: actual-id" }));
	const target = facts.nodes.target;
	if (!target) throw new Error("Missing fixture target");
	target.base = { ...side, path: "old", codebase: "old", codebaseRoot: "old" };
	rendered.rerender(view());
	await user.hover(screen.getByRole("button", { name: "Codebase boundary: previous-id, actual-id" }));
	expect(await screen.findByRole("tooltip")).toHaveTextContent("Base: previous-id codebaseGuide: guides/old");
	expect(screen.getByRole("tooltip")).toHaveTextContent("Current: actual-id codebaseGuide: guides/target");
});

it("inspects canonical transitions, filtered entries and inclusive subtrees without mounting a navigator", () => {
	const facts = analysis([
		node(".", { children: ["transition", "nested", "__proto__"] }),
		node("transition", {
			children: ["transition/hidden.md"],
			kind: "deleted",
			repo: ".",
			base: { path: "transition", kind: "file", repository: "." },
			current: { path: "transition", kind: "directory", repository: "." },
			statistics: { added: 2, removed: 1, binary: false },
		}),
		node("transition/hidden.md", {
			kind: "added",
			repo: ".",
			classification: { value: "docs" },
			effectiveEmphasis: { value: "hidden" },
			statistics: { added: 5, removed: 2, binary: false },
		}),
		node("nested", { kind: "modified", repo: "nested", statistics: { added: 99, removed: 99, binary: true } }),
		node("__proto__", {
			kind: "renamed",
			from: "old-name",
			repo: ".",
			statistics: { added: 0, removed: 0, binary: false },
		}),
	]);
	suite.createHttpScenario(unconfiguredHubHandler(), fileHandler(facts));
	const review = analyzeChanges(facts, identity, initialFilters());
	const view = (path: string, model = review) => (
		<QueryClientProvider client={client}>
			<ForgeTheme env="test">
				<SelectionViewer onRefreshSummary={() => {}} review={model} selectedPath={path} />
			</ForgeTheme>
		</QueryClientProvider>
	);
	const rendered = render(view("."));
	const details = within(screen.getByRole("region", { name: "Selection details" }));
	expect(details.getByText("3 of 4 files")).toBeInTheDocument();
	expect(details.getAllByRole("img", { name: "3 files, 2 added lines, 1 removed lines" }).length).toBeGreaterThan(0);

	expect(details.getByRole("table", { name: "Matching changes by type and importance" })).toBeInTheDocument();
	rendered.rerender(view("transition"));
	expect(details.getByText("1 of 2 files")).toBeInTheDocument();
	expect(details.getByRole("region", { name: "Selected entry metadata" })).toHaveTextContent("Deleted entry");
	expect(details.getByText(/Own change: 1 removed lines, 2 added lines/)).toBeInTheDocument();
	rendered.rerender(view("transition/hidden.md"));
	expect(details.getByText(/outside the current filters/)).toHaveAttribute("role", "status");
	expect(details.getByText("Docs")).toBeInTheDocument();
	expect(details.getByText("None")).toBeInTheDocument();
	rendered.rerender(view("__proto__"));
	expect(details.getByRole("heading", { name: "__proto__" })).toBeInTheDocument();
	expect(details.getByText(/No line changes were reported/)).toBeInTheDocument();
	rendered.rerender(view("nested"));
	expect(details.getByText("Binary change. Line totals are unavailable.")).toBeInTheDocument();

	const empty = analyzeChanges(analysis([node(".")]), identity, initialFilters());
	rendered.rerender(view("nested", empty));
	expect(details.getByRole("heading", { name: "nested" })).toBeInTheDocument();
	expect(details.getByText("No changed entries in this subtree.")).toBeInTheDocument();
	rendered.rerender(view("missing", empty));
	expect(details.getByText("This repository was unavailable when the server started.")).toBeInTheDocument();
});

it("prunes empty and filtered repositories while retaining canonical ancestors of matching repositories", async () => {
	const user = userEvent.setup();
	const repositories: WorkspaceIdentity = {
		...identity,
		repositories: identity.repositories.filter((repository) => repository.status === "available"),
	};
	const filters = initialFilters();
	function view(facts: WorkspaceAnalysis) {
		return (
			<ForgeTheme env="test">
				<ChangesNavigator
					showFolderCounters={false}
					onToggleFolderCounters={() => {}}
					review={analyzeChanges(facts, repositories, filters)}
					analysis={facts}
					identity={repositories}
					filters={filters}
					onFiltersChange={() => {}}
					selectedPath={undefined}
					onSelect={() => {}}
				/>
			</ForgeTheme>
		);
	}
	const rendered = render(view(analysis([node(".")])));
	expect(screen.queryByRole("button", { name: "Select ." })).not.toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select nested" })).not.toBeInTheDocument();
	expect(within(screen.getByRole("navigation", { name: "Changed files" })).getByText("No changes")).toBeInTheDocument();
	rendered.rerender(
		view(
			analysis([
				node(".", { children: ["nested"] }),
				node("nested", { children: ["nested/hidden.ts"] }),
				node("nested/hidden.ts", { kind: "added", repo: "nested", effectiveEmphasis: { value: "hidden" } }),
			]),
		),
	);
	expect(screen.queryByRole("button", { name: "Select ." })).not.toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select nested" })).not.toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select nested/hidden.ts" })).not.toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "Changed files" })).getByText("No changes match the filters"),
	).toBeInTheDocument();
	rendered.rerender(
		view(
			analysis([
				node(".", { children: ["tools"] }),
				node("tools", { children: ["tools/repository"] }),
				node("tools/repository", {
					children: ["tools/repository/file.ts"],
					current: {
						path: "tools/repository",
						kind: "directory",
						repository: "tools/repository",
						repositoryRoot: "tools/repository",
					},
				}),
				node("tools/repository/file.ts", { kind: "added", repo: "tools/repository" }),
			]),
		),
	);
	expect(screen.getByRole("button", { name: "Select ." })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select tools" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select tools/repository" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select tools/repository/file.ts" })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Collapse tools" }));
	expect(screen.queryByRole("button", { name: "Select tools/repository" })).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Expand tools" }));
	expect(screen.getByRole("button", { name: "Select tools/repository/file.ts" })).toBeInTheDocument();
});

it("retains manual collapse through new descendants and filter hide/restore without reopening a selected branch", async () => {
	const user = userEvent.setup();
	let filters = initialFilters();
	const repositories: WorkspaceIdentity = {
		...identity,
		repositories: [{ path: "a/new/empty", status: "available", gitRoot: "/fixture/a/new/empty" }],
	};
	const first = analysis([
		node(".", { children: ["a"] }),
		node("a", { children: ["a/keep.ts"] }),
		node("a/keep.ts", { kind: "modified" }),
	]);
	const refreshed = analysis([
		node(".", { children: ["a"] }),
		node("a", { children: ["a/keep.ts", "a/new"] }),
		node("a/keep.ts", { kind: "modified" }),
		node("a/new", { children: ["a/new/file.ts"] }),
		node("a/new/file.ts", { kind: "added" }),
	]);
	function view(facts: WorkspaceAnalysis, selectedPath: string | undefined) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<ChangesNavigator
						showFolderCounters={false}
						onToggleFolderCounters={() => {}}
						review={analyzeChanges(facts, repositories, filters)}
						analysis={facts}
						identity={repositories}
						filters={filters}
						onFiltersChange={() => {}}
						selectedPath={selectedPath}
						onSelect={() => {}}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view(first, "a/keep.ts"));
	expect(screen.getByRole("button", { name: "Select a/keep.ts" })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Collapse a" }));
	filters = { ...filters, types: new Set() };
	rendered.rerender(view(first, "a/keep.ts"));
	expect(screen.queryByRole("button", { name: "Select a" })).not.toBeInTheDocument();
	filters = initialFilters();
	rendered.rerender(view(refreshed, "a/keep.ts"));
	expect(screen.getByRole("button", { name: "Expand a" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select a/new/file.ts" })).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Expand a" }));
	expect(screen.getByRole("button", { name: "Collapse a/new" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select a/new/file.ts" })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Collapse a" }));
	rendered.rerender(view(refreshed, "."));
	rendered.rerender(view(refreshed, "a/new/file.ts"));
	expect(screen.getByRole("button", { name: "Collapse a" })).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Select a/new/empty" })).not.toBeInTheDocument();
});

it("reveals a pending address on first resolution without revealing it again on later observations", async () => {
	const user = userEvent.setup();
	const filters = initialFilters();
	const first = analysis([
		node(".", { children: ["src"] }),
		node("src", { children: ["src/old.ts"] }),
		node("src/old.ts", { kind: "modified" }),
	]);
	const resolved = analysis([
		node(".", { children: ["src"] }),
		node("src", { children: ["src/new.ts"] }),
		node("src/new.ts", { kind: "added" }),
	]);
	function view(facts: WorkspaceAnalysis) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<ChangesNavigator
						showFolderCounters={false}
						onToggleFolderCounters={() => {}}
						review={analyzeChanges(facts, undefined, filters)}
						analysis={facts}
						identity={undefined}
						filters={filters}
						onFiltersChange={() => {}}
						selectedPath="src/new.ts"
						onSelect={() => {}}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view(first));
	await user.click(screen.getByRole("button", { name: "Collapse src" }));
	rendered.rerender(view(resolved));
	expect(screen.getByRole("button", { name: "Select src/new.ts", pressed: true })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Collapse src" }));
	rendered.rerender(view(resolved));
	expect(screen.getByRole("button", { name: "Expand src" })).toBeInTheDocument();
});

it("coordinates both public data owners while retaining filters, disclosure, selection and divider width", async () => {
	const user = userEvent.setup();
	let identityReads = 0;
	let analysisReads = 0;
	const facts = analysis([
		node(".", { children: ["src"] }),
		node("src", { children: ["src/file.ts"] }),
		node("src/file.ts", { kind: "modified", statistics: { added: 1, removed: 0, binary: false } }),
	]);
	suite.createHttpScenario(
		unconfiguredHubHandler(),
		...emptyWorkspaceAgentsHandlers(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		configurationReloadHandler(),
		fileHandler(facts),
		http.get("http://localhost/api/workspace", () => {
			identityReads++;
			return Response.json(identity);
		}),
		http.get("http://localhost/api/changes/analysis", () => {
			analysisReads++;
			return Response.json(facts);
		}),
	);
	render(
		<QueryClientProvider client={suite.createQueryClient()}>
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<WorkspaceReview selectedPath="src/file.ts" onNavigate={() => {}} />
				</ForgeTheme>
			</QueryClientProvider>
		</QueryClientProvider>,
	);
	await screen.findByRole("button", { name: "Select src/file.ts", pressed: true });
	await user.click(screen.getByRole("button", { name: "Docs", pressed: true }));
	await user.click(screen.getByRole("button", { name: "Collapse src" }));
	const divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
	divider.focus();
	await user.keyboard("{ArrowLeft}");
	const width = divider.getAttribute("aria-valuenow");
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(identityReads).toBe(2);
	expect(analysisReads).toBe(2);
	expect(screen.getByRole("button", { name: "Docs", pressed: false })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand src" })).toBeInTheDocument();
	expect(screen.getByRole("heading", { name: "src/file.ts" })).toBeInTheDocument();
	expect(divider).toHaveAttribute("aria-valuenow", width);
});

it("consumes explicit same-path reveals once while preserving unrelated collapsed branches", async () => {
	const user = userEvent.setup();
	const filters = initialFilters();
	const facts = analysis([
		node(".", { children: ["a", "b"] }),
		node("a", { children: ["a/file.ts"] }),
		node("a/file.ts", { kind: "modified" }),
		node("b", { children: ["b/file.ts"] }),
		node("b/file.ts", { kind: "added" }),
	]);
	function view(occurrence?: number) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<ChangesNavigator
						showFolderCounters={false}
						onToggleFolderCounters={() => {}}
						review={analyzeChanges(facts, undefined, filters)}
						analysis={facts}
						identity={undefined}
						filters={filters}
						onFiltersChange={() => {}}
						selectedPath="a/file.ts"
						onSelect={() => {}}
						revealRequest={occurrence === undefined ? undefined : { path: "a/file.ts", occurrence }}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view());
	await user.click(screen.getByRole("button", { name: "Collapse a" }));
	await user.click(screen.getByRole("button", { name: "Collapse b" }));
	rendered.rerender(view(1));
	expect(screen.getByRole("button", { name: "Select a/file.ts", pressed: true })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand b" })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Collapse a" }));
	rendered.rerender(view(1));
	expect(screen.getByRole("button", { name: "Expand a" })).toBeInTheDocument();
	rendered.rerender(view(2));
	expect(screen.getByRole("button", { name: "Select a/file.ts", pressed: true })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand b" })).toBeInTheDocument();
});

it("invalidates an unresolved reveal when a newer address supersedes its target", async () => {
	const user = userEvent.setup();
	const filters = initialFilters();
	const first = analysis([
		node(".", { children: ["a", "b"] }),
		node("a", { children: ["a/old.ts"] }),
		node("a/old.ts", { kind: "modified" }),
		node("b", { children: ["b/file.ts"] }),
		node("b/file.ts", { kind: "added" }),
	]);
	const resolved = analysis([
		node(".", { children: ["a", "b"] }),
		node("a", { children: ["a/old.ts", "a/late.ts"] }),
		node("a/old.ts", { kind: "modified" }),
		node("a/late.ts", { kind: "added" }),
		node("b", { children: ["b/file.ts"] }),
		node("b/file.ts", { kind: "added" }),
	]);
	function view(facts: WorkspaceAnalysis, selectedPath: string, occurrence: number, target: string) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<ChangesNavigator
						showFolderCounters={false}
						onToggleFolderCounters={() => {}}
						review={analyzeChanges(facts, undefined, filters)}
						analysis={facts}
						identity={undefined}
						filters={filters}
						onFiltersChange={() => {}}
						selectedPath={selectedPath}
						onSelect={() => {}}
						revealRequest={{ path: target, occurrence }}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view(first, "a/late.ts", 1, "a/late.ts"));
	await user.click(screen.getByRole("button", { name: "Collapse a" }));
	rendered.rerender(view(first, "b/file.ts", 2, "b/file.ts"));
	rendered.rerender(view(resolved, "b/file.ts", 2, "b/file.ts"));
	expect(screen.getByRole("button", { name: "Expand a" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Select b/file.ts", pressed: true })).toBeInTheDocument();
});

it("owns signal disclosure and canonical source access independently of a navigator", async () => {
	const user = userEvent.setup();
	const sources: string[] = [];
	const reveals: string[] = [];
	const facts = analysis([
		node(".", { children: ["transition"] }),
		node("transition", {
			kind: "deleted",
			base: { path: "transition", kind: "file" },
			current: { path: "transition", kind: "directory" },
			children: ["transition/hidden.md"],
			signals: [{ severity: "warning", message: "Direct transition", handler: "workspace" }],
			signalCounts: { warning: 1, notice: 1 },
		}),
		node("transition/hidden.md", {
			kind: "added",
			classification: { value: "docs" },
			effectiveEmphasis: { value: "hidden" },
			signals: [{ severity: "notice", message: "Hidden descendant", handler: "codebase:docs" }],
			signalCounts: { warning: 0, notice: 1 },
		}),
	]);
	suite.createHttpScenario(unconfiguredHubHandler(), fileHandler(facts));
	function view(path: string, occurrence?: number) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<SelectionViewer
						onRefreshSummary={() => {}}
						review={analyzeChanges(facts, identity, initialFilters())}
						signals={analyzeSignals(facts)}
						selectedPath={path}
						inspectionRequest={occurrence === undefined ? undefined : { path, occurrence }}
						onSourceNavigate={(source) => sources.push(source)}
						onReveal={(source) => reveals.push(source)}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view("transition"));
	expect(screen.queryByRole("region", { name: "Signal details" })).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Show signal details" }));
	const details = within(screen.getByRole("region", { name: "Signal details" }));
	expect(details.getByText("Direct transition")).toBeInTheDocument();
	expect(details.getByText("Hidden descendant")).toBeInTheDocument();
	expect(details.queryByRole("button", { name: "Reveal file transition" })).not.toBeInTheDocument();
	await user.click(details.getByRole("button", { name: "Inspect source transition" }));
	await user.click(details.getByRole("button", { name: "Reveal file transition/hidden.md" }));
	expect(sources).toEqual(["transition"]);
	expect(reveals).toEqual(["transition/hidden.md"]);
	await user.click(screen.getByRole("button", { name: "Hide signal details" }));
	rendered.rerender(view("transition", 1));
	expect(screen.getByRole("region", { name: "Signal details" })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Hide signal details" }));
	rendered.rerender(view("transition", 1));
	expect(screen.queryByRole("region", { name: "Signal details" })).not.toBeInTheDocument();
	rendered.rerender(view("missing", 2));
	expect(
		screen.queryByRole("button", { name: /Inspect warnings|Inspect notices|Show signal details/ }),
	).not.toBeInTheDocument();
});

it("does not reopen viewer details for an obsolete unresolved inspection", async () => {
	const user = userEvent.setup();
	const first = analysis([
		node(".", { children: ["current"] }),
		node("current", {
			kind: "modified",
			signals: [{ severity: "notice", message: "Current concern", handler: "workspace" }],
			signalCounts: { warning: 0, notice: 1 },
		}),
	]);
	const resolved = analysis([
		...Object.values(first.nodes),
		node("late", {
			kind: "added",
			signals: [{ severity: "warning", message: "Obsolete concern", handler: "workspace" }],
			signalCounts: { warning: 1, notice: 0 },
		}),
	]);
	suite.createHttpScenario(unconfiguredHubHandler(), fileHandler(resolved));
	function view(facts: WorkspaceAnalysis, path: string, occurrence: number, target: string) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<SelectionViewer
						onRefreshSummary={() => {}}
						review={analyzeChanges(facts, identity, initialFilters())}
						signals={analyzeSignals(facts)}
						selectedPath={path}
						inspectionRequest={{ path: target, occurrence }}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view(first, "late", 1, "late"));
	rendered.rerender(view(first, "current", 2, "current"));
	expect(screen.getByRole("region", { name: "Signal details" })).toHaveTextContent("Current concern");
	await user.click(screen.getByRole("button", { name: "Hide signal details" }));
	rendered.rerender(view(resolved, "current", 2, "current"));
	expect(screen.queryByRole("region", { name: "Signal details" })).not.toBeInTheDocument();
});

it("invalidates pending inspection after leaving its addressed target even when returning to the origin", async () => {
	const initial = analysis([node(".", { children: ["current"] }), node("current", { kind: "modified" })]);
	const resolved = analysis([
		node(".", { children: ["current", "late"] }),
		node("current", { kind: "modified" }),
		node("late", {
			kind: "added",
			signals: [{ severity: "warning", message: "Late concern", handler: "workspace" }],
			signalCounts: { notice: 0, warning: 1 },
		}),
	]);
	suite.createHttpScenario(unconfiguredHubHandler(), fileHandler(resolved));
	function view(facts: WorkspaceAnalysis, path: string) {
		return (
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<SelectionViewer
						onRefreshSummary={() => {}}
						review={analyzeChanges(facts, identity, initialFilters())}
						signals={analyzeSignals(facts)}
						selectedPath={path}
						inspectionRequest={{ path: "late", occurrence: 1 }}
					/>
				</ForgeTheme>
			</QueryClientProvider>
		);
	}
	const rendered = render(view(initial, "current"));
	rendered.rerender(view(initial, "late"));
	rendered.rerender(view(initial, "current"));
	rendered.rerender(view(resolved, "late"));
	expect(screen.getByRole("button", { name: "Show signal details" })).toBeInTheDocument();
	expect(screen.queryByRole("region", { name: "Signal details" })).not.toBeInTheDocument();
});

async function resetWidth(user: ReturnType<typeof userEvent.setup>, divider: HTMLElement) {
	// jsdom lacks pointer capture for the clicks preceding dblclick. Chromium covers dragging.
	Object.assign(divider, {
		setPointerCapture() {},
		hasPointerCapture: () => false,
		releasePointerCapture() {},
	});
	await user.dblClick(divider);
}

it("retains independent sidebar preferences through temporary bounds and restores live defaults on reset", async () => {
	const user = userEvent.setup();
	const facts = analysis([node(".")]);
	suite.createHttpScenario(
		...emptyWorkspaceAgentsHandlers(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		unconfiguredHubHandler(),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(facts)),
	);
	function mount() {
		return render(
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<WorkspaceReview onNavigate={() => {}} />
				</ForgeTheme>
			</QueryClientProvider>,
		);
	}
	function resize(width: number) {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
		act(() => window.dispatchEvent(new Event("resize")));
	}
	resize(1200);
	window.localStorage.setItem("forge-sidebar-width", "510");
	let rendered = mount();
	let divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
	expect(divider).toHaveAttribute("aria-valuenow", "510");
	divider.focus();
	await user.keyboard("{ArrowLeft}");
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	expect(window.localStorage.getItem("forge-sidebar-width")).toBe("490");
	const rail = screen.getByRole("separator", { name: "Resize workspace sidebar" });
	expect(rail).toHaveAttribute("aria-valuenow", "244");
	rail.focus();
	await user.keyboard("{ArrowRight}{ArrowRight}");
	expect(rail).toHaveAttribute("aria-valuenow", "284");
	expect(window.localStorage.getItem("forge-workspace-sidebar-width")).toBe("284");
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	resize(1024);
	expect(rail).toHaveAttribute("aria-valuenow", "264");
	expect(divider).toHaveAttribute("aria-valuenow", "451");
	await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	await user.click(screen.getByRole("button", { name: "Show sidebar" }));
	expect(divider).toHaveAttribute("aria-valuenow", "451");
	expect(window.localStorage.getItem("forge-workspace-sidebar-width")).toBe("284");
	resize(600);
	expect(divider).toHaveAttribute("aria-valuenow", "355");
	expect(window.localStorage.getItem("forge-sidebar-width")).toBe("490");
	rendered.unmount();
	rendered = mount();
	divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
	expect(divider).toHaveAttribute("aria-valuenow", "355");
	resize(1440);
	const restored = screen.getByRole("separator", { name: "Resize workspace sidebar" });
	expect(restored).toHaveAttribute("aria-valuenow", "284");
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	await resetWidth(user, divider);
	expect(window.localStorage.getItem("forge-sidebar-width")).toBeNull();
	expect(divider).toHaveAttribute("aria-valuenow", "439");
	await resetWidth(user, restored);
	expect(window.localStorage.getItem("forge-workspace-sidebar-width")).toBeNull();
	expect(restored).toHaveAttribute("aria-valuenow", "244");
	expect(divider).toHaveAttribute("aria-valuenow", "454");
	await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
	expect(divider).toHaveAttribute("aria-valuenow", "547");
	await user.click(screen.getByRole("button", { name: "Show sidebar" }));
	resize(1024);
	expect(divider).toHaveAttribute("aria-valuemax", "463");
	rendered.unmount();
	for (const saved of ["", " ", "not-a-width", "Infinity", "0", "-20"]) {
		window.localStorage.setItem("forge-sidebar-width", saved);
		rendered = mount();
		expect(screen.getByRole("separator", { name: "Resize changes sidebar" })).toHaveAttribute("aria-valuenow", "400");
		rendered.unmount();
	}
	for (const [saved, displayed] of [
		["1", "240"],
		["900", "463"],
	] as const) {
		window.localStorage.setItem("forge-sidebar-width", saved);
		rendered = mount();
		divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
		expect(divider).toHaveAttribute("aria-valuenow", displayed);
		expect(window.localStorage.getItem("forge-sidebar-width")).toBe(saved);
		rendered.unmount();
	}
});

it("keeps resizing usable when storage access, reads or writes are blocked", async () => {
	const user = userEvent.setup();
	const facts = analysis([node(".")]);
	suite.createHttpScenario(
		...emptyWorkspaceAgentsHandlers(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		unconfiguredHubHandler(),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(facts)),
	);
	for (const failure of ["access", "read", "write", "remove"]) {
		window.localStorage.removeItem("forge-sidebar-width");
		window.localStorage.removeItem("forge-workspace-sidebar-width");
		window.localStorage.removeItem("forge-workspace-sidebar-collapsed");
		const blocked = () => {
			throw new DOMException("Storage blocked", "SecurityError");
		};
		if (failure === "access") vi.spyOn(window, "localStorage", "get").mockImplementation(blocked);
		if (failure === "read") vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
		if (failure === "write") vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
		if (failure === "remove") vi.spyOn(Storage.prototype, "removeItem").mockImplementation(blocked);
		const rendered = render(
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<WorkspaceReview onNavigate={() => {}} />
				</ForgeTheme>
			</QueryClientProvider>,
		);
		const divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
		expect(divider).toHaveAttribute("aria-valuenow", "400");
		divider.focus();
		await user.keyboard("{ArrowRight}");
		expect(divider).toHaveAttribute("aria-valuenow", "420");
		const rail = screen.getByRole("separator", { name: "Resize workspace sidebar" });
		rail.focus();
		await user.keyboard("{ArrowLeft}");
		expect(rail).toHaveAttribute("aria-valuenow", "224");
		await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
		expect(screen.queryByRole("separator", { name: "Resize workspace sidebar" })).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Show sidebar" }));
		expect(rail).toHaveAttribute("aria-valuenow", "224");
		expect(divider).toHaveAttribute("aria-valuenow", "420");
		await resetWidth(user, rail);
		await resetWidth(user, divider);
		expect(rail).toHaveAttribute("aria-valuenow", "244");
		expect(divider).toHaveAttribute("aria-valuenow", "400");
		rendered.unmount();
		vi.restoreAllMocks();
	}
});

it("shows source Markdown KiB size indicators beside canonical Markdown files while retaining selection and line summaries", async () => {
	const paths = [
		"growth.md",
		"shrink.MD",
		"added.md",
		"deleted.md",
		"unchanged.md",
		"minor.md",
		"unavailable.md",
		"unknown.md",
		"renamed-in.md",
		"renamed-out.txt",
		"link.md",
		"transition.md",
	];
	const entries = paths.map((path) =>
		node(path, {
			kind: "modified",
			repo: ".",
			statistics: { added: 2, removed: 1, binary: false },
		}),
	);
	const facts = analysis([node(".", { children: paths, markdownBytes: { base: 1024, current: 2048 } }), ...entries]);
	Object.assign(facts.nodes["growth.md"] ?? {}, { markdownBytes: { base: 23962, current: 24678 } });
	Object.assign(facts.nodes["shrink.MD"] ?? {}, { markdownBytes: { base: 12902, current: 11059 } });
	Object.assign(facts.nodes["added.md"] ?? {}, { kind: "added", markdownBytes: { base: null, current: 3277 } });
	Object.assign(facts.nodes["deleted.md"] ?? {}, { kind: "deleted", markdownBytes: { base: 5120, current: null } });
	Object.assign(facts.nodes["unchanged.md"] ?? {}, { markdownBytes: { base: 2048, current: 2048 } });
	Object.assign(facts.nodes["minor.md"] ?? {}, { markdownBytes: { base: 2048, current: 2070 } });
	Object.assign(facts.nodes["unavailable.md"] ?? {}, { markdownBytes: null });
	Object.assign(facts.nodes["renamed-in.md"] ?? {}, {
		kind: "renamed",
		from: "old.txt",
		markdownBytes: { base: 1024, current: 1331 },
	});
	Object.assign(facts.nodes["renamed-out.txt"] ?? {}, {
		kind: "renamed",
		from: "old.md",
		markdownBytes: { base: 1024, current: 2048 },
	});
	Object.assign(facts.nodes["link.md"] ?? {}, {
		markdownBytes: { base: 1024, current: 512 },
		current: { path: "link.md", kind: "symlink", repository: "." },
	});
	Object.assign(facts.nodes["transition.md"] ?? {}, {
		markdownBytes: { base: 1024, current: 2048 },
		base: { path: "transition.md", kind: "file", repository: "." },
		current: { path: "transition.md", kind: "directory", repository: "." },
	});
	const filters = initialFilters();
	const onSelect = vi.fn();
	render(
		<QueryClientProvider client={client}>
			<ForgeTheme env="test">
				<ChangesNavigator
					showFolderCounters={false}
					onToggleFolderCounters={() => {}}
					review={analyzeChanges(facts, identity, filters)}
					analysis={facts}
					identity={identity}
					filters={filters}
					onFiltersChange={() => {}}
					selectedPath="growth.md"
					onSelect={onSelect}
				/>
				<SelectionViewer
					onRefreshSummary={() => {}}
					review={analyzeChanges(facts, identity, filters)}
					selectedPath="."
				/>
			</ForgeTheme>
		</QueryClientProvider>,
	);
	const navigation = screen.getByRole("navigation", { name: "Changed files" });
	for (const [path, marker, description] of [
		["growth.md", "23.4+0.7", "Markdown size: 23.4 KiB, +0.7 KiB"],
		["shrink.MD", "12.6−1.8", "Markdown size: 12.6 KiB, -1.8 KiB"],
		["added.md", "3.2", "Markdown size: 3.2 KiB (added)"],
		["deleted.md", "5.0", "Markdown size: 5.0 KiB (deleted)"],
		["unchanged.md", "2.0", "Markdown size: 2.0 KiB (unchanged)"],
		["minor.md", "2.0", "Markdown size: 2.0 KiB (minor change)"],
		["unavailable.md", "—", "Markdown size unavailable"],
		["renamed-in.md", "1.0+0.3", "Markdown size: 1.0 KiB, +0.3 KiB"],
		["link.md", "1.0−0.5", "Markdown size: 1.0 KiB, -0.5 KiB"],
	] as const) {
		const button = within(navigation).getByRole("button", { name: `Select ${path}` });
		const indicator = button.nextElementSibling;
		expect(indicator?.textContent).toBe(marker);
		const delta = marker.split(/[+−]/)[1];
		expect(indicator?.firstElementChild?.textContent).toBe(delta);
		expect(indicator).toHaveAttribute("aria-hidden", "true");
		expect(button).toHaveAccessibleDescription(description);
	}
	for (const path of [".", "unknown.md", "renamed-out.txt", "transition.md"]) {
		const button = within(navigation).getByRole("button", { name: `Select ${path}` });
		expect(button).not.toHaveAttribute("aria-description");
		expect(button.nextElementSibling).toBeNull();
	}
	expect(
		screen.getByRole("img", { name: "Shown changes: 12 changed files, 12 removed lines, 24 added lines" }),
	).toBeInTheDocument();
	const details = screen.getByRole("region", { name: "Selection details" });
	expect(within(details).getByRole("table", { name: "Matching changes by type and importance" })).toBeInTheDocument();
	expect(details).not.toHaveTextContent("Markdown size");
	const user = userEvent.setup();
	await user.click(within(navigation).getByRole("button", { name: "Select growth.md", pressed: true }));
	expect(onSelect).toHaveBeenLastCalledWith("growth.md", false);
	await user.keyboard("{Control>}");
	await user.click(within(navigation).getByRole("button", { name: "Select growth.md" }));
	await user.keyboard("{/Control}");
	expect(onSelect).toHaveBeenLastCalledWith("growth.md", true);
});
