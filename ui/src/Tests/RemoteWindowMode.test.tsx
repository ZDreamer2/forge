// @vitest-environment jsdom
import type {
	AnalysisWireNode,
	CurrentIssueDocuments,
	ServerHubSelection,
	WorkspaceAnalysis,
} from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
const identity = () => Response.json({ workspace: { root: "/fixture", name: "Sample" }, repositories: [] });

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
		".": { ...node("."), children: ["a.ts"] },
		"a.ts": { ...node("a.ts"), kind: "modified", statistics: { added: 1, removed: 0, binary: false } },
	},
};

const checkedAt = "2026-11-01T00:00:00.000Z";
const hubSelection: ServerHubSelection = {
	source: { status: "selected", url: "http://127.0.0.1:4200/" },
	servers: [
		{
			id: "peer",
			name: "Peer Workspace",
			url: "http://127.0.0.1:4312/",
			workspaceRoot: "/peer",
			availability: { status: "reachable", checkedAt, lastReachableAt: checkedAt, error: null, stale: false },
		},
	],
	lastSuccessAt: checkedAt,
	error: null,
	stale: false,
};

function serve() {
	const network = suite.createHttpScenario(
		...reviewContextHandlers(),
		fileHandler(analysis),
		http.get(workspace, identity),
	);
	const context = { status: "selected" as const, issue, stale: false };
	network.use(
		workspaceSummariesHandler(context),
		http.get("http://localhost/api/server-hub/selection", () => Response.json(hubSelection)),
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
						content: "- Chunk 1: Remote window",
						structure: {
							status: "valid",
							intro: [],
							items: [{ kind: "chunk", number: 1, status: "planned", title: "Remote window", line: 1, details: [] }],
						},
					},
					spec: { status: "available", path: "plans/42-A/IssueSpec.md", content: "# Spec" },
				},
			} satisfies CurrentIssueDocuments),
		),
		http.get(`${current}/chunk-plans`, () =>
			Response.json({
				status: "available",
				issue,
				stale: false,
				entries: [],
				defaultPlanPath: null,
			}),
		),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
	);
	return network;
}

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	readonly url: string;
	closed = false;
	private listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();

	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}

	addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	removeEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
		this.listeners.get(type)?.delete(listener);
	}

	emit(type: string, data: unknown) {
		const event = new MessageEvent(type, { data: JSON.stringify(data) });
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}

	close() {
		this.closed = true;
	}
}

it("keeps the workspace sidebar by default in remote-window mode, preserves window across navigation, and follows SSE commands", async () => {
	serve();
	FakeEventSource.instances = [];
	vi.stubGlobal("EventSource", FakeEventSource);
	const user = userEvent.setup();

	history.pushState({}, "", "/?window=herdr&resume=1");
	render(<App queryClient={suite.createQueryClient()} env="test" />);

	await waitFor(() => expect(screen.getByRole("heading", { name: "Sample" })).toBeInTheDocument());
	expect(screen.getByRole("button", { name: /show sidebar|collapse sidebar/i })).toBeInTheDocument();
	expect(document.title).toBe("Forge [herdr] — Sample");
	expect(new URLSearchParams(window.location.search).get("window")).toBe("herdr");
	expect(new URLSearchParams(window.location.search).has("resume")).toBe(false);
	expect(new URLSearchParams(window.location.search).has("sidebar")).toBe(false);

	expect(FakeEventSource.instances).toHaveLength(1);
	expect(FakeEventSource.instances[0]?.url).toBe("/api/remote-window/events?window=herdr");

	const peerSidebarLink = await screen.findByRole("link", { name: /Peer Workspace/ });
	expect(peerSidebarLink).toHaveAttribute("href", "http://127.0.0.1:4312/?resume=1&window=herdr");

	await user.click(screen.getByRole("button", { name: "Issue" }));
	await waitFor(() => expect(new URLSearchParams(window.location.search).get("view")).toBe("issue"));
	expect(new URLSearchParams(window.location.search).get("window")).toBe("herdr");

	// Same-origin resume keeps current view intact; explicit target switches via router.
	await act(async () => {
		FakeEventSource.instances[0]?.emit("navigate", { url: `${window.location.origin}/?window=herdr&resume=1` });
	});
	expect(new URLSearchParams(window.location.search).get("view")).toBe("issue");

	await act(async () => {
		FakeEventSource.instances[0]?.emit("navigate", { url: `${window.location.origin}/?window=herdr` });
	});
	await waitFor(() => expect(new URLSearchParams(window.location.search).get("view")).toBeNull());
	expect(new URLSearchParams(window.location.search).get("window")).toBe("herdr");
});

it("hides the workspace sidebar and preserves sidebar=hidden when explicitly requested", async () => {
	serve();
	FakeEventSource.instances = [];
	vi.stubGlobal("EventSource", FakeEventSource);
	const user = userEvent.setup();

	history.pushState({}, "", "/?window=herdr&sidebar=hidden&resume=1");
	render(<App queryClient={suite.createQueryClient()} env="test" />);

	await waitFor(() => expect(screen.getByRole("heading", { name: "Sample" })).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: /show sidebar|collapse sidebar/i })).toBeNull();
	expect(screen.queryByRole("complementary", { name: /workspace/i })).toBeNull();
	expect(screen.queryByRole("navigation", { name: /workspaces/i })).toBeNull();
	expect(new URLSearchParams(window.location.search).get("sidebar")).toBe("hidden");

	const trigger = screen.getByRole("button", { name: "Switch workspace: Sample" });
	await user.click(trigger);
	const picker = within(await screen.findByRole("dialog", { name: /Switch workspace/ }));
	const peer = await picker.findByRole("link", { name: /Peer Workspace/ });
	expect(peer).toHaveAttribute("href", "http://127.0.0.1:4312/?resume=1&window=herdr&sidebar=hidden");
	expect(await picker.findByRole("link", { current: "page", name: /Sample · A/ })).toBeVisible();
	await user.keyboard("{Escape}");
	expect(trigger).toHaveFocus();
	await user.click(screen.getByRole("button", { name: "Quick open" }));
	const dialog = await screen.findByRole("dialog", { name: "Quick open" });
	const peerQuickLink = await within(dialog).findByRole("link", { name: /Peer Workspace/ });
	expect(peerQuickLink).toHaveAttribute("href", "http://127.0.0.1:4312/?resume=1&window=herdr&sidebar=hidden");
	await user.keyboard("{Escape}");

	await user.click(screen.getByRole("button", { name: "Issue" }));
	await waitFor(() => expect(new URLSearchParams(window.location.search).get("view")).toBe("issue"));
	expect(new URLSearchParams(window.location.search).get("window")).toBe("herdr");
	expect(new URLSearchParams(window.location.search).get("sidebar")).toBe("hidden");
});
