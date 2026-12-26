// @vitest-environment jsdom
import type { AnalysisWireNode, CurrentIssueDocuments, WorkspaceAnalysis } from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { fileHandler, reviewContextHandlers, workspaceSummariesHandler } from "../Lib/Testing/Testing";

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup(), () => vi.restoreAllMocks()],
	runCleanup: (finish) => act(finish),
});
const workspace = "http://localhost/api/workspace";
const current = "http://localhost/api/issues/current";
const issue = { id: "42", forgeDirectory: "plans/42-A" };
const planPath = "plans/42-A/01-Test/ChunkPlan.md";
const identity = () => Response.json({ workspace: { root: "/fixture", name: "Sample" }, repositories: [] });
const key = "forge-workspace-location:v1:/fixture";
const saved = JSON.stringify({
	lastLocation: { path: "a.ts" },
	issueDocument: "roadmap",
	comparisonPaths: { "{}": "a.ts" },
});
function node(path: string): AnalysisWireNode {
	return {
		path,
		children: [],
		classification: { value: "code" },
		effectiveEmphasis: { value: "normal" },
		signals: [],
		signalCounts: { notice: 0, warning: 0 },
		rawTotals: { added: 0, removed: 0 },
		attentionTotals: { added: 0, removed: 0 },
	};
}
const analysis: WorkspaceAnalysis = {
	root: ".",
	handlers: {},
	codebases: {},
	guidance: { workspace: [], codebases: {} },
	nodes: {
		".": { ...node("."), children: ["a.ts", "b.ts"] },
		...Object.fromEntries(
			["a.ts", "b.ts"].map((path) => [
				path,
				{ ...node(path), kind: "modified", statistics: { added: 0, removed: 0, binary: false } },
			]),
		),
	},
};
function serve() {
	const network = suite.createHttpScenario(
		...reviewContextHandlers(),
		fileHandler(analysis),
		http.get(workspace, identity),
	);
	const reads = vi.fn();
	const context = { status: "selected" as const, issue, stale: false };
	network.use(
		workspaceSummariesHandler(context),
		http.get(current, () => Response.json(context)),
		http.get(`${current}/documents`, () =>
			Response.json({
				status: "available",
				issue,
				stale: false,
				documents: {
					roadmap: {
						status: "available",
						path: "plans/42-A/IssueRoadmap.md",
						content: "[Plan](01-Test/ChunkPlan.md)",
						structure: {
							status: "invalid",
							diagnostics: [{ line: 1, message: "Add at least one '- Chunk N: title' item." }],
						},
					},
					spec: { status: "available", path: "plans/42-A/IssueSpec.md", content: "# Specification" },
				},
			} satisfies CurrentIssueDocuments),
		),
		http.get(`${current}/chunk-plans`, () =>
			Response.json({
				status: "available",
				issue,
				stale: false,
				entries: [{ planPath, chunkNumber: "01", name: "Test" }],
				defaultPlanPath: planPath,
			}),
		),
		http.get("http://localhost/api/changes/analysis", ({ request }) => {
			reads();
			return Response.json(
				new URL(request.url).searchParams.has("comparison")
					? { ...analysis, comparison: { kind: "chunk-plan", planPath, synthetic: true } }
					: analysis,
			);
		}),
	);
	return { network, reads };
}
function open(search: string) {
	const user = userEvent.setup();
	history.pushState({}, "", `/${search}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return user;
}
const button = (name: string) => screen.getByRole("button", { name });
const selected = (path: string) => screen.findByRole("button", { name: `Select ${path}`, pressed: true });
function deferIdentity(network: ReturnType<typeof serve>["network"]) {
	const pending = network.deferResponse();
	network.use(http.get(workspace, ({ request }) => pending.handle(request)));
	return pending;
}
function observeStorage() {
	const get = vi.spyOn(Storage.prototype, "getItem");
	const set = vi.spyOn(Storage.prototype, "setItem");
	return () =>
		expect(
			[...get.mock.calls, ...set.mock.calls].filter(([key]) => key.startsWith("forge-workspace-location:")),
		).toEqual([]);
}

it("restores distinct review files and the Issue document, honoring explicit switches and deselection", async () => {
	serve();
	const user = open("?path=a.ts");
	await selected("a.ts");
	await user.click(button("ChunkPlan"));
	await user.click(await screen.findByRole("button", { name: "Select b.ts" }));
	await selected("b.ts");
	await user.click(button("Issue"));
	await user.click(await screen.findByRole("button", { name: "IssueSpec.md" }));
	await screen.findByText("Specification");
	await user.click(button("Changes"));
	await selected("a.ts");
	await user.click(button("Issue"));
	await screen.findByText("Specification");
	await user.click(button("IssueRoadmap.md"));
	await user.click(await screen.findByRole("link", { name: "Plan" }));
	await selected("b.ts");
	expect(new URLSearchParams(location.search).get("planPath")).toBe(planPath);
	await user.click(button("Select b.ts"));
	await user.click(button("Changes"));
	await selected("a.ts");
	await user.click(button("ChunkPlan"));
	await screen.findByRole("button", { name: "Select b.ts", pressed: false });
	expect(new URLSearchParams(location.search).has("path")).toBe(false);
});

it("defers a return to Changes until identity arrives and skips an intermediate overview on Back", async () => {
	const { network, reads } = serve();
	localStorage.setItem(key, saved);
	const pending = deferIdentity(network);
	const user = open("?view=issue");
	await screen.findByRole("link", { name: "Plan" });
	await user.click(button("Changes"));
	expect(location.search).toBe("?view=issue");
	expect(reads).not.toHaveBeenCalled();
	await act(async () => pending.release(identity()));
	await selected("a.ts");
	history.back();
	await screen.findByRole("link", { name: "Plan" });
});

it("waits for verified identity before storage or analysis and replaces the handoff in history", async () => {
	const { network, reads } = serve();
	localStorage.setItem(key, saved);
	const untouched = observeStorage();
	const pending = deferIdentity(network);
	history.replaceState({}, "", "/?view=issue");
	open("?resume=1");
	await screen.findByText(/Resuming workspace/);
	await waitFor(() => expect(pending.request).toBeDefined());
	expect(screen.queryByRole("button", { current: "page" })).toBeNull();
	untouched();
	expect(reads).not.toHaveBeenCalled();
	await act(async () => pending.release(identity()));
	await selected("a.ts");
	expect(location.search).toBe("?path=a.ts");
	history.back();
	await screen.findByRole("link", { name: "Plan" });
	expect(location.search).toBe("?view=issue");
});

it.each(["", "?path=b.ts"])("honors the explicit URL /%s despite a saved location", async (search) => {
	serve();
	localStorage.setItem(key, saved);
	open(search);
	await screen.findByRole("heading", { name: "Sample" });
	await screen.findByRole("button", { name: "Select b.ts", pressed: !!search });
	expect(location.search).toBe(search);
	expect(JSON.parse(localStorage.getItem(key) ?? "null").lastLocation).toEqual(search ? { path: "b.ts" } : {});
});

it.each(["Retry workspace", "Working Changes"])("recovers a failed handoff via %s", async (action) => {
	const { network, reads } = serve();
	localStorage.setItem(key, saved);
	const untouched = observeStorage();
	network.use(http.get(workspace, () => new Response(null, { status: 503 })));
	const user = open("?resume=1");
	const length = history.length;
	await screen.findByRole("button", { name: action });
	expect(screen.getByRole("alert")).toBeVisible();
	expect(location.search).toBe("?resume=1");
	untouched();
	expect(reads).not.toHaveBeenCalled();
	network.use(http.get(workspace, identity));
	await user.click(button(action));
	const retry = action === "Retry workspace";
	await screen.findByRole("button", { name: "Select a.ts", pressed: retry });
	expect(location.search).toBe(retry ? "?path=a.ts" : "");
	expect(history.length).toBe(length);
});

it("lets a manual destination replace a pending handoff even when identity arrives later", async () => {
	const { network } = serve();
	localStorage.setItem(key, saved);
	const pending = deferIdentity(network);
	const user = open("?resume=1");
	const length = history.length;
	await user.click(await screen.findByRole("button", { name: "Issue" }));
	await screen.findByRole("link", { name: "Plan" });
	await act(async () => pending.release(identity()));
	await screen.findByRole("heading", { name: "Sample" });
	expect(location.search).toBe("?view=issue");
	expect(history.length).toBe(length);
});

it("keeps in-session selections when accessing localStorage throws", async () => {
	serve();
	vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
		throw new DOMException("Blocked", "SecurityError");
	});
	const user = open("?path=a.ts");
	await selected("a.ts");
	await user.click(button("Issue"));
	await screen.findByRole("link", { name: "Plan" });
	await user.click(button("Changes"));
	await selected("a.ts");
});

it("keeps a saved file when returning without identity and retrying from the fallback overview", async () => {
	const { network } = serve();
	localStorage.setItem(key, JSON.stringify({ ...JSON.parse(saved), lastLocation: { view: "issue" } }));
	network.use(http.get(workspace, () => new Response(null, { status: 503 })));
	const user = open("?view=issue");
	await screen.findByRole("button", { name: "Retry workspace" });
	await user.click(button("Changes"));
	await screen.findByRole("button", { name: "Select a.ts", pressed: false });
	network.use(http.get(workspace, identity));
	await user.click(button("Retry workspace"));
	await screen.findByRole("heading", { name: "Sample" });
	expect(location.search).toBe("");
	expect(JSON.parse(localStorage.getItem(key) ?? "null")).toMatchObject({
		lastLocation: { path: "a.ts" },
		comparisonPaths: { "{}": "a.ts" },
	});
	cleanup();
	open("?resume=1");
	await selected("a.ts");
});
