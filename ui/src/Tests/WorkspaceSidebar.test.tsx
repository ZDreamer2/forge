// @vitest-environment jsdom
import type {
	AnalysisWireNode,
	ServerHubSelection,
	ServerHubServers,
	WorkspaceAnalysis,
	WorkspaceIdentity,
	WorkspaceSummaries,
	WorkspaceSummary,
} from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import {
	configurationReloadHandler,
	configurationReloadResult,
	emptyWorkspaceSummariesHandler,
	fileHandler,
	noChunkPlansHandler,
	noCurrentIssueHandler,
	unconfiguredHubHandler,
} from "../Lib/Testing/Testing";

vi.mock(
	"../Components/WorkspaceReview/Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer",
	async () => (await import("../Lib/Testing/Testing")).rendererBoundary(),
);

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup(), () => vi.unstubAllGlobals()],
	runCleanup: (finish) => act(finish),
});
const identity: WorkspaceIdentity = {
	workspace: { name: "Actual checkout", root: "/fixture" },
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
const analysis: WorkspaceAnalysis = {
	root: ".",
	handlers: {},
	codebases: {},
	guidance: { workspace: [], codebases: {} },
	nodes: {
		".": node(".", { children: ["a.ts", "b.ts"] }),
		"a.ts": node("a.ts", { kind: "modified", statistics: { added: 0, removed: 0, binary: false } }),
		"b.ts": node("b.ts", { kind: "modified", statistics: { added: 0, removed: 0, binary: false } }),
	},
};
function server(
	name: string,
	url: string,
	status: "unknown" | "reachable" | "unavailable" = "reachable",
	stale = false,
): ServerHubServers["servers"][number] {
	return {
		id: `fixture-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
		name,
		url,
		availability: {
			status,
			stale: status === "unknown" || stale,
			checkedAt: status === "unknown" ? null : "2026-11-01T00:00:00.000Z",
			lastReachableAt: status === "reachable" ? "2026-11-01T00:00:00.000Z" : null,
			error: status === "unavailable" ? "Probe failed" : null,
		},
	};
}
function snapshot(servers: ServerHubSelection["servers"], extra: Partial<ServerHubSelection> = {}): ServerHubSelection {
	return {
		source: { status: "selected", url: "http://127.0.0.1:4200/" },
		servers,
		lastSuccessAt: servers === null ? null : "2026-11-01T00:00:00.000Z",
		error: null,
		stale: false,
		...extra,
	};
}
function summary(
	currentIssue: WorkspaceSummary["currentIssue"] = { status: "none", issue: null, stale: false },
	max: number | null = 0,
	repositories: WorkspaceSummary["outgoingCommits"]["repositories"] = [],
): WorkspaceSummary {
	return { currentIssue, outgoingCommits: { max, repositories, observedAt: "2026-11-01T00:00:00.000Z" } };
}
function reviewHandlers() {
	return [
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		configurationReloadHandler(),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
		fileHandler(analysis),
	];
}
function switcher() {
	return within(screen.getByRole("navigation", { name: "Workspaces" }));
}
function sidebar() {
	return within(screen.getByRole("complementary", { name: "Workspace navigation" }));
}
function header() {
	return within(document.querySelector("header[data-workspace-header]") as HTMLElement);
}

it("preserves literal registration order and exact URL matches, refreshing only on explicit Refresh", async () => {
	const user = userEvent.setup();
	const entries = [
		server("<img src=x onerror=alert(1)>", "http://localhost"),
		server("Different port", "http://localhost:4321/"),
		server("Duplicate current", "http://localhost/"),
		server("Different path", "http://localhost/other/"),
		server("Different host", "http://127.0.0.1/"),
	];
	let reads = 0;
	const network = suite.createHttpScenario(
		...reviewHandlers(),
		http.get("http://localhost/api/server-hub/selection", () => {
			reads++;
			return Response.json(snapshot(entries));
		}),
	);
	const unavailable = { status: "unavailable", summary: null, error: "Timed out" } as const;
	network.use(
		http.get("http://localhost/api/workspaces/summaries", () =>
			Response.json({
				current: summary(),
				servers: entries.map((entry, index) => {
					if (index === 1) return { ...entry, ...unavailable, url: "http://localhost:4322/" };
					if (index === 4) return { ...entry, ...unavailable, id: "old-id" };
					if (index === 3) return { ...entry, ...unavailable, url: "http://localhost/other" };
					return { ...entry, ...unavailable };
				}),
			} satisfies WorkspaceSummaries),
		),
	);
	window.history.replaceState({}, "", "/?path=a.ts#review-fragment");
	const client = suite.createQueryClient();
	const mounted = render(<App queryClient={client} env="test" />);
	await screen.findByRole("button", { name: "Select a.ts", pressed: true });
	await switcher().findByRole("link", { name: /Duplicate current.*No current issue/ });
	const links = switcher().getAllByRole("link");
	expect(links).toHaveLength(entries.length);
	for (const [index, link] of links.entries()) {
		expect(link).toHaveAttribute(
			"href",
			index === 3 ? "http://localhost/other?resume=1" : new URL("?resume=1", entries[index]?.url).href,
		);
		const issue = index === 0 || index === 2 ? " · No current issue" : index === 3 ? " · Summary unavailable" : "";
		expect(link).toHaveAccessibleName(`${entries[index]?.name} · Reachable${issue}`);
		expect(link.getAttribute("aria-current")).toBe(index === 0 || index === 2 ? "page" : null);
	}
	expect(await header().findByRole("heading", { level: 1, name: identity.workspace.name })).toBeVisible();
	expect(sidebar().getByRole("heading", { name: "Workspaces" })).toBeVisible();
	expect(document.querySelector("img[onerror]")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Select b.ts" }));
	await act(async () => window.history.back());
	await screen.findByRole("button", { name: "Select a.ts", pressed: true });
	await act(async () => window.history.forward());
	await screen.findByRole("button", { name: "Select b.ts", pressed: true });
	await user.click(screen.getByRole("button", { name: "Code" }));
	expect(screen.queryByRole("button", { name: "Select ." })).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	network.use(http.get("http://localhost/api/changes/analysis", () => new Response("failed", { status: 503 })));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await screen.findByRole("button", { name: "Retry changes" });
	network.use(http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)));
	await user.click(screen.getByRole("button", { name: "Retry changes" }));
	await waitFor(() => expect(screen.queryByRole("button", { name: "Retry changes" })).not.toBeInTheDocument());
	await act(async () => {
		window.dispatchEvent(new Event("focus"));
		document.dispatchEvent(new Event("visibilitychange"));
		window.dispatchEvent(new Event("offline"));
		window.dispatchEvent(new Event("online"));
	});
	mounted.unmount();
	render(<App queryClient={client} env="test" />);
	await screen.findByRole("navigation", { name: "Workspaces" });
	await switcher().findByRole("link", { name: /Duplicate current/ });
	expect(reads).toBe(3);
});

it("keeps the initial inspection pending on collapse and replaces it on Refresh while hidden", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...reviewHandlers());
	const initial = network.deferResponse();
	let reads = 0;
	let reloaded = false;
	network.use(
		http.get("http://localhost/api/server-hub/selection", ({ request }) => {
			reads++;
			if (reads === 1) return initial.handle(request);
			expect(reloaded).toBe(true);
			return Response.json(snapshot([server("After reload", "http://localhost/")]));
		}),
		http.post("http://localhost/api/configuration/reload", () => {
			reloaded = true;
			return Response.json(configurationReloadResult());
		}),
	);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await waitFor(() => expect(initial.request).toBeDefined());
	const navigation = screen.getByRole("complementary", { name: "Workspace navigation" });
	await user.click(sidebar().getByRole("button", { name: "Collapse sidebar" }));
	expect(navigation).not.toBeVisible();
	expect(await header().findByRole("heading", { level: 1, name: identity.workspace.name })).toBeVisible();
	const refresh = header().getByRole("button", { name: "Refresh workspace" });
	await waitFor(() => expect(refresh).toBeEnabled());
	expect(initial.state).toBe("pending");
	await user.click(refresh);
	await within(navigation).findByText("After reload");
	expect(initial.state).toBe("cancelled");
	await user.click(header().getByRole("button", { name: "Show sidebar" }));
	expect(switcher().getByRole("link", { name: /After reload/ })).toBeVisible();
	expect(reads).toBe(2);
});

it("remembers desktop collapse across remounts and hands focus back only on explicit toggles", async () => {
	const user = userEvent.setup();
	suite.createHttpScenario(...reviewHandlers(), unconfiguredHubHandler());
	const client = suite.createQueryClient();
	const mount = () => render(<App queryClient={client} env="test" />);
	const mounted = mount();
	const collapse = await screen.findByRole("button", { name: "Collapse sidebar" });
	expect(collapse).not.toHaveFocus();
	await user.click(collapse);
	expect(header().getByRole("button", { name: "Show sidebar" })).toHaveFocus();
	mounted.unmount();
	const collapsed = mount();
	const show = await screen.findByRole("button", { name: "Show sidebar" });
	expect(show).not.toHaveFocus();
	expect(screen.queryByRole("complementary", { name: "Workspace navigation" })).not.toBeInTheDocument();
	await user.click(show);
	expect(sidebar().getByRole("button", { name: "Collapse sidebar" })).toHaveFocus();
	collapsed.unmount();
	mount();
	expect(await screen.findByRole("complementary", { name: "Workspace navigation" })).toBeVisible();
});

it("dismisses the narrow overlay without changing the desktop preference or stealing focus on resize", async () => {
	const user = userEvent.setup();
	suite.createHttpScenario(...reviewHandlers(), unconfiguredHubHandler());
	function resize(width: number) {
		vi.stubGlobal("innerWidth", width);
		act(() => window.dispatchEvent(new Event("resize")));
	}
	resize(1000);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	const main = await screen.findByRole("main");
	const desktop = window.localStorage.getItem("forge-workspace-sidebar-collapsed");
	for (const dismissal of ["Escape", "backdrop", "collapse"]) {
		await user.click(header().getByRole("button", { name: "Show sidebar" }));
		const collapse = sidebar().getByRole("button", { name: "Collapse sidebar" });
		expect(collapse).toHaveFocus();
		expect(main.closest("[inert]")).not.toBeNull();
		expect(window.localStorage.getItem("forge-workspace-sidebar-collapsed")).toBe(desktop);
		if (dismissal === "Escape") await user.keyboard("{Escape}");
		else if (dismissal === "backdrop") {
			await user.click(document.querySelector("[data-workspace-backdrop]") as HTMLElement);
		} else await user.click(collapse);
		expect(main.closest("[inert]")).toBeNull();
		expect(header().getByRole("button", { name: "Show sidebar" })).toHaveFocus();
		expect(window.localStorage.getItem("forge-workspace-sidebar-collapsed")).toBe(desktop);
	}
	await user.click(header().getByRole("button", { name: "Show sidebar" }));
	resize(1001);
	expect(main.closest("[inert]")).toBeNull();
	const refresh = header().getByRole("button", { name: "Refresh workspace" });
	await waitFor(() => expect(refresh).toBeEnabled());
	refresh.focus();
	resize(1000);
	expect(header().getByRole("button", { name: "Show sidebar" })).toBeVisible();
	expect(refresh).toHaveFocus();
	resize(1001);
	expect(sidebar().getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
	expect(refresh).toHaveFocus();
});

it("keeps actual unmatched identity when filters hide the root and resolves deferred local inspection independently", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...reviewHandlers());
	const pending = network.deferResponse();
	network.use(http.get("http://localhost/api/server-hub/selection", ({ request }) => pending.handle(request)));
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("heading", { name: identity.workspace.name });
	await waitFor(() => expect(pending.request).toBeDefined());
	expect(sidebar().getByText(/loading/i)).toBeInTheDocument();
	expect(switcher().queryByRole("link")).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Code" }));
	expect(screen.queryByRole("button", { name: "Select ." })).not.toBeInTheDocument();
	expect(screen.getByRole("heading", { name: identity.workspace.name })).toBeVisible();
	await act(async () =>
		pending.release(Response.json(snapshot(null, { source: { status: "unconfigured", url: null } }))),
	);
	expect(await sidebar().findByText("Switcher not configured")).toBeInTheDocument();
	const local = await switcher().findByRole("link", { name: "Actual checkout · No current issue", current: "page" });
	expect(local).toHaveAttribute("href", "http://localhost/?resume=1");
	expect(local.querySelector("[data-status]")).toBeNull();
	expect(screen.getByRole("heading", { name: identity.workspace.name })).toBeVisible();
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled();
});

it("discloses each workspace's outgoing details without navigating or dismissing the narrow overlay", async () => {
	const user = userEvent.setup();
	vi.stubGlobal("innerWidth", 1000);
	const peer = { ...server("Peer", "http://localhost:4301/"), id: "current" };
	const partial = server("Partial", "http://localhost:4302/");
	const unknown = server("Unknown", "http://localhost:4303/");
	const failed = server("Failed", "http://localhost:4304/");
	const network = suite.createHttpScenario(...reviewHandlers());
	network.use(
		http.get("http://localhost/api/server-hub/selection", () =>
			Response.json(snapshot([peer, partial, unknown, failed])),
		),
		http.get("http://localhost/api/workspaces/summaries", () =>
			Response.json({
				current: summary(undefined, 7, [
					{ path: "z/<repo>", status: "available", count: 7, base: "origin-main" },
					{ path: "app", status: "available", count: 2, base: "upstream" },
					{ path: "old", status: "unavailable", reason: "broken_upstream" },
				]),
				servers: [
					{
						...peer,
						status: "available",
						summary: summary({
							status: "selected",
							issue: { forgeDirectory: "plans/team/42-New", id: "42" },
							stale: true,
						}),
						error: null,
					},
					{
						...partial,
						status: "available",
						summary: summary({ status: "unavailable", issue: null, stale: true }, 0, [
							{ path: ".", status: "available", count: 0, base: "origin-head" },
							{ path: "new", status: "unavailable", reason: "no_base" },
						]),
						error: null,
					},
					{
						...unknown,
						status: "available",
						summary: summary(undefined, null, [{ path: "empty", status: "unavailable", reason: "unborn_head" }]),
						error: null,
					},
					{ ...failed, status: "unavailable", summary: null, error: "Peer timed out" },
				],
			} satisfies WorkspaceSummaries),
		),
	);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await user.click(await screen.findByRole("button", { name: "Show sidebar" }));
	const toggle = (name: string) => switcher().getByRole("button", { name: `Outgoing commits for ${name}` });
	const local = await switcher().findByRole("button", { name: "Outgoing commits for Actual checkout" });
	expect(switcher().getAllByRole("link")[0]).toHaveAccessibleName("Actual checkout · No current issue");
	expect(switcher().getByRole("link", { name: "Peer · Reachable · 42-New (stale)" })).toHaveTextContent(
		"42-New (stale)",
	);
	expect(switcher().queryByText(/plans\/team/)).not.toBeInTheDocument();
	expect(switcher().getByRole("link", { name: /Partial.*Current issue unavailable/ })).toBeVisible();
	expect(switcher().getByRole("link", { name: "Failed · Reachable · Summary unavailable" })).toBeVisible();
	expect(local.closest("a")).toBeNull();
	expect(local.getAttribute("title")).toBeNull();
	expect(local).toHaveTextContent("↑ 7 ?");
	expect(local).toHaveAccessibleDescription("Highest known count: 7. Some repositories unavailable");
	expect(toggle("Partial")).toHaveAccessibleDescription("Some repositories unavailable");
	expect(toggle("Unknown")).toHaveAccessibleDescription("Outgoing counts unavailable");
	expect(local).toHaveAttribute("aria-expanded", "false");
	const url = location.href;
	await user.click(local);
	expect(local).toHaveAttribute("aria-expanded", "true");
	expect(screen.getByRole("navigation", { name: "Workspaces" })).toHaveTextContent(
		/z\/<repo> · 7 ahead of origin\/main.*app · 2 ahead of upstream.*old · Configured upstream unavailable/,
	);
	expect(toggle("Peer")).not.toHaveTextContent(/0|↑/);
	await user.click(toggle("Peer"));
	expect(switcher().getByText("No participating repositories.")).toBeVisible();
	await user.click(local);
	expect(switcher().queryByText("z/<repo>")).not.toBeInTheDocument();
	expect(toggle("Peer")).toHaveAttribute("aria-expanded", "true");
	for (const name of ["Partial", "Unknown", "Failed"]) {
		expect(toggle(name)).toHaveTextContent("?");
		expect(toggle(name)).not.toHaveTextContent(/0|↑/);
		await user.click(toggle(name));
	}
	expect(switcher().getByText(/0 ahead of origin\/HEAD/)).toBeVisible();
	expect(switcher().getByText(/No comparison base/)).toBeVisible();
	expect(switcher().getByText(/No commits on this branch/)).toBeVisible();
	expect(switcher().getByText("Peer timed out")).toBeVisible();
	expect(location.href).toBe(url);
});

it("contains summary failures separately from hub feedback and recovers retained rows on Refresh", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...reviewHandlers(), unconfiguredHubHandler());
	let failed = true;
	network.use(
		http.get("http://localhost/api/workspaces/summaries", () =>
			failed ? new Response(null, { status: 503 }) : Response.json({ current: summary(), servers: null }),
		),
	);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByText("Workspace summaries unavailable");
	expect(await switcher().findByRole("link", { name: "Actual checkout" })).toBeVisible();
	expect(sidebar().getByText("Switcher not configured")).toBeVisible();
	async function refresh(fail: boolean) {
		failed = fail;
		const button = header().getByRole("button", { name: "Refresh workspace" });
		await waitFor(() => expect(button).toBeEnabled());
		await user.click(button);
	}
	await refresh(false);
	const local = await switcher().findByRole("link", { name: "Actual checkout · No current issue" });
	expect(sidebar().queryByText("Workspace summaries unavailable")).not.toBeInTheDocument();
	await refresh(true);
	expect(await sidebar().findByText("Workspace summaries are stale")).not.toHaveAttribute("data-warning", "true");
	expect(local).toHaveTextContent("No current issue");
	expect(sidebar().getByText("Switcher not configured")).toBeVisible();
	await refresh(false);
	await waitFor(() => expect(sidebar().queryByText("Workspace summaries are stale")).not.toBeInTheDocument());
});

it("keeps retained destinations and each recorded stale status actionable through a hub failure", async () => {
	const user = userEvent.setup();
	const entries = [
		server("Stale unknown", "http://localhost:4301/", "unknown", true),
		server("Stale unavailable", "http://localhost:4302/", "unavailable", true),
		server("Stale reachable", "http://localhost:4303/", "reachable", true),
	];
	suite.createHttpScenario(
		...reviewHandlers(),
		http.get("http://localhost/api/server-hub/selection", () =>
			Response.json(snapshot(entries, { error: "<script>hub offline</script>", stale: true })),
		),
	);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("navigation", { name: "Workspaces" });
	await switcher().findByRole("link", { name: /Stale unknown/ });
	for (const entry of entries) {
		const link = switcher().getByRole("link", { name: new RegExp(entry.name) });
		expect(link).toHaveAttribute("href", `${entry.url}?resume=1`);
		expect(link).toHaveAccessibleName(new RegExp(`${entry.availability.status}.*stale observation`, "i"));
		expect(link).toHaveTextContent(new RegExp(`${entry.name}.*stale`, "i"));
		await user.hover(link);
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
		await user.unhover(link);
		link.focus();
		expect(link).toHaveFocus();
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
	}
	await user.hover(sidebar().getByText(/Hub list unavailable/i));
	expect(await screen.findByRole("tooltip")).toHaveTextContent("<script>hub offline</script>");
	expect(screen.getByRole("tooltip")).toHaveTextContent(/reload the page/i);
	await user.unhover(sidebar().getByText(/Hub list unavailable/i));
	expect(screen.getByRole("heading", { name: identity.workspace.name })).toBeVisible();
	expect(screen.getByRole("button", { name: "Select a.ts" })).toBeEnabled();
	expect(document.querySelector("script")).toBeNull();
});

it("distinguishes waiting, an empty list, unavailable configuration and old-server inspection failure without blocking identity recovery", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...reviewHandlers());
	const scenarios = [
		{ response: () => Response.json(snapshot(null)), label: /waiting/i },
		{ response: () => Response.json(snapshot([])), label: /no.*destinations/i },
		{
			response: () =>
				Response.json(
					snapshot(null, { source: { status: "configuration-unavailable", url: null }, error: "Bad local YAML" }),
				),
			label: /configuration/i,
		},
		{ response: () => Response.json(snapshot(null, { error: "Hub did not answer" })), label: /unavailable/i },
		{ response: () => new Response("old server", { status: 404 }), label: /unavailable/i },
	];
	for (const scenario of scenarios) {
		network.use(http.get("http://localhost/api/server-hub/selection", scenario.response));
		const mounted = render(<App queryClient={suite.createQueryClient()} env="test" />);
		await screen.findByRole("heading", { name: identity.workspace.name });
		await sidebar().findByText(scenario.label);
		expect(sidebar().queryByText("Switcher not configured")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Select a.ts" })).toBeEnabled();
		expect(sidebar().queryByRole("button", { name: /refresh|retry/i })).not.toBeInTheDocument();
		mounted.unmount();
	}
	network.use(http.get("http://localhost/api/workspace", () => new Response("failed", { status: 503 })));
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("button", { name: "Retry workspace" });
	expect(screen.getByRole("heading", { name: "Workspace" })).toBeVisible();
	const warning = await sidebar().findByText(/unavailable/i);
	await user.hover(warning);
	expect(await screen.findByRole("tooltip")).toHaveTextContent("404");
	expect(screen.getByRole("tooltip")).toHaveTextContent(/reload the page/i);
	await user.unhover(warning);
	network.use(
		http.get("http://localhost/api/server-hub/selection", () => {
			throw new Error("Unexpected failed inspection retry");
		}),
	);
	network.use(http.get("http://localhost/api/workspace", () => Response.json(identity)));
	await user.click(screen.getByRole("button", { name: "Retry workspace" }));
	expect(await screen.findByRole("heading", { name: identity.workspace.name })).toBeVisible();
	expect(sidebar().getByText(/unavailable/i)).toBeInTheDocument();
});

it("reconciles an external issue switch while collapsed without replacing the open ChunkPlan", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...reviewHandlers(), unconfiguredHubHandler());
	const observation = network.deferResponse();
	const first = { id: null, forgeDirectory: "plans/First" };
	const next = { id: null, forgeDirectory: "plans/Next" };
	let issue = first;
	let reloads = 0;
	const planPath = `${first.forgeDirectory}/01-Preview/ChunkPlan.md`;
	network.use(
		http.get("http://localhost/api/workspaces/summaries", ({ request }) => observation.handle(request)),
		http.get("http://localhost/api/issues/current", () => Response.json({ status: "selected", issue, stale: false })),
		http.get("http://localhost/api/issues/current/chunk-plans", () => {
			const path = `${issue.forgeDirectory}/01-Preview/ChunkPlan.md`;
			return Response.json({
				status: "available",
				issue,
				stale: false,
				entries: [{ planPath: path, name: "Preview", chunkNumber: "1" }],
				defaultPlanPath: path,
			});
		}),
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json({ ...analysis, comparison: { kind: "chunk-plan", planPath, synthetic: true } }),
		),
		http.post("http://localhost/api/configuration/reload", () => {
			reloads++;
			return Response.json(configurationReloadResult());
		}),
	);
	window.history.replaceState({}, "", `/?${new URLSearchParams({ comparison: "chunk-plan", planPath, path: "b.ts" })}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("button", { name: "Select b.ts", pressed: true });
	const views = within(screen.getByRole("navigation", { name: "Workspace views" }));
	await waitFor(() => expect(views.getByRole("button", { name: "ChunkPlan" })).toBeEnabled());
	const current = header().getByRole("status", { name: "Current issue" });
	expect(current).toHaveTextContent(first.forgeDirectory);
	expect(views.getByText("First / 01-Preview")).toBeVisible();
	const url = location.href;
	await user.click(sidebar().getByRole("button", { name: "Collapse sidebar" }));
	await waitFor(() => expect(observation.request).toBeDefined());
	issue = next;
	await act(async () =>
		observation.release(
			Response.json({ current: summary({ status: "selected", issue, stale: false }), servers: null }),
		),
	);
	await waitFor(() => expect(current).toHaveTextContent(next.forgeDirectory));
	await user.click(views.getByRole("button", { name: "More comparisons" }));
	await user.click(await screen.findByRole("button", { name: "All ChunkPlans" }));
	expect(
		await screen.findByRole("button", { name: "Chunk 1: Preview · plans/Next/01-Preview/ChunkPlan.md" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: `Chunk 1: Preview · ${planPath}` })).not.toBeInTheDocument();
	expect(location.href).toBe(url);
	expect(views.getByTitle(planPath)).toHaveTextContent("First / 01-Preview");
	expect(screen.getByRole("button", { name: "Select b.ts", pressed: true })).toBeVisible();
	await user.keyboard("{Escape}");
	await user.click(header().getByRole("button", { name: "Show sidebar" }));
	expect(switcher().getByRole("link", { name: "Actual checkout · Next", current: "page" })).toBeVisible();
	expect(reloads).toBe(0);
});

it("resumes invalid addresses locally only for a verified current checkout and stops saving after a root swap", async () => {
	const user = userEvent.setup();
	const key = "forge-workspace-location:v1:/fixture";
	localStorage.setItem(
		key,
		JSON.stringify({ lastLocation: { path: "a.ts" }, issueDocument: "roadmap", comparisonPaths: { "{}": "a.ts" } }),
	);
	const network = suite.createHttpScenario(
		...reviewHandlers(),
		http.get("http://localhost/api/server-hub/selection", () =>
			Response.json(snapshot([server("Here", "http://localhost/")])),
		),
	);
	const pending = network.deferResponse();
	network.use(http.get("http://localhost/api/workspace", ({ request }) => pending.handle(request)));
	history.replaceState({}, "", "/?resume=1&path=b.ts");
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByText("Invalid comparison address.");
	const link = await screen.findByRole("link", { name: /Here/ });
	async function intercepted() {
		let handled = false;
		// Observe React's decision before suppressing jsdom's unsupported page load.
		document.addEventListener(
			"click",
			(event) => {
				handled = event.defaultPrevented;
				event.preventDefault();
			},
			{ once: true },
		);
		await user.click(link);
		return handled;
	}
	expect(await intercepted()).toBe(false);
	await act(async () => pending.release(Response.json(identity)));
	await screen.findByRole("heading", { name: identity.workspace.name });
	expect(await intercepted()).toBe(true);
	await screen.findByRole("button", { name: "Select a.ts", pressed: true });
	const saved = localStorage.getItem(key);
	expect(await intercepted()).toBe(true);
	expect(location.search).toBe("?path=a.ts");
	for (const workspace of [{ name: "Replacement", root: "/replacement" }, identity.workspace]) {
		network.use(http.get("http://localhost/api/workspace", () => Response.json({ ...identity, workspace })));
		await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
		await screen.findByRole("heading", { name: workspace.name });
		expect(await intercepted()).toBe(false);
		await user.click(screen.getByRole("button", { name: "Select b.ts" }));
		expect(localStorage.getItem(key)).toBe(saved);
		expect(localStorage.getItem("forge-workspace-location:v1:/replacement")).toBeNull();
	}
});
