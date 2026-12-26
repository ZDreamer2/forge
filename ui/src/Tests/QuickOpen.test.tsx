// @vitest-environment jsdom
import type { ChunkPlanCatalog, ServerHubSelection, WorkspaceAnalysis } from "@forge/api-contract";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { reviewContextHandlers } from "../Lib/Testing/Testing";

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup(), () => vi.unstubAllGlobals()],
	runCleanup: (finish) => act(finish),
});
const shortcut = "{Control>}k{/Control}";
const quick = { name: "Quick open" };
const analysis: WorkspaceAnalysis = {
	root: ".",
	nodes: {},
	codebases: {},
	handlers: {},
	guidance: { workspace: [], codebases: {} },
};
function serve() {
	return suite.createHttpScenario(
		...reviewContextHandlers(),
		http.get("http://localhost/api/workspace", () =>
			Response.json({
				workspace: { root: "/fixture", name: "Devbox" },
				repositories: [{ path: ".", status: "available", gitRoot: "/fixture" }],
			}),
		),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
	);
}
async function start() {
	const user = userEvent.setup();
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	await screen.findByRole("heading", { name: "Devbox" });
	return user;
}
async function palette() {
	const dialog = within(await screen.findByRole("dialog", quick));
	const input = dialog.getByRole("searchbox");
	await waitFor(() => expect(input).toHaveFocus());
	return { dialog, input };
}

it("shares the collapsed sidebar snapshot and traverses filtered views and retained links", async () => {
	const network = serve();
	const checkedAt = "2026-11-01T00:00:00.000Z";
	const hub: ServerHubSelection = {
		source: { status: "selected", url: "http://localhost:4200/" },
		servers: ["Zeta", "Alpha"].map((name, index) => ({
			name,
			id: name,
			url: index ? "http://localhost:4201/" : "http://localhost/",
			workspaceRoot: null,
			availability: { status: "reachable", checkedAt, lastReachableAt: checkedAt, error: null, stale: false },
		})),
		lastSuccessAt: checkedAt,
		error: "Offline",
		stale: true,
	};
	const planPath = "plans/42-Test/01-Demo/ChunkPlan.md";
	const catalog: ChunkPlanCatalog = {
		status: "available",
		issue: { id: "42", forgeDirectory: "plans/42-Test" },
		stale: true,
		entries: [{ planPath, name: "Demo", chunkNumber: "1" }],
		defaultPlanPath: planPath,
	};
	let reads = 0;
	network.use(
		http.get("http://localhost/api/server-hub/selection", () => {
			reads++;
			return Response.json(hub);
		}),
		http.get("http://localhost/api/issues/current/chunk-plans", () => Response.json(catalog)),
	);
	const user = await start();
	await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
	fireEvent.keyDown(window, { key: "л", code: "KeyK", ctrlKey: true });
	const { dialog, input } = await palette();
	expect(await dialog.findByText("Hub list unavailable")).toBeVisible();
	expect(dialog.getByText(/Showing retained destinations. Reload the page/)).toBeVisible();
	expect(await dialog.findByRole("button", { name: /ChunkPlan.*stale/ })).toBeVisible();
	const links = dialog.getAllByRole("link");
	expect(links.map((link) => link.textContent)).toEqual(["Zeta", "Alpha"]);
	expect(links[0]).toHaveAccessibleName("Zeta · Reachable");
	expect(links[0]).toHaveAttribute("aria-current", "page");
	expect(links[1]).toHaveAttribute("href", "http://localhost:4201/?resume=1");
	await user.keyboard("a{ArrowDown}");
	expect(dialog.getByRole("button", { name: /ChunkPlan/ })).toHaveFocus();
	await user.keyboard("{ArrowDown}");
	expect(dialog.getByRole("button", { name: "Changes" })).toHaveFocus();
	await user.keyboard("{ArrowDown}");
	expect(links[0]).toHaveFocus();
	await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
	expect(input).toHaveFocus();
	await user.clear(input);
	await user.keyboard("reachable{Enter}");
	expect(dialog.getByText("No matching destinations")).toBeVisible();
	await user.clear(input);
	await user.keyboard("ALP");
	const alpha = dialog.getByRole("link");
	expect(alpha).toHaveAccessibleName("Alpha · Reachable");
	const follow = vi.fn((event: Event) => event.preventDefault());
	alpha.addEventListener("click", follow);
	await user.keyboard("{Enter}");
	expect(follow).toHaveBeenCalledOnce();
	await user.clear(input);
	await user.keyboard("working{Enter}");
	expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument();
	await user.keyboard(shortcut);
	await palette();
	await user.keyboard("zeta{Enter}");
	expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument();
	expect(location.search).toBe("");
	expect(reads).toBe(1);
});

it.each([
	["mr", "Open merge request", "GitLab MR link"],
	["commits", "Compare commits", "Repository"],
])("hands focus to %s and then More without reopening over another dialog", async (term, title, field) => {
	serve();
	const user = await start();
	await user.click(screen.getByRole("button", quick));
	const { dialog } = await palette();
	expect(dialog.queryByRole("button", { name: /ChunkPlan/ })).not.toBeInTheDocument();
	await user.keyboard(`${term}{Enter}`);
	const modal = await screen.findByRole("dialog", { name: title });
	await waitFor(() => expect(within(modal).getByLabelText(field)).toHaveFocus());
	await user.keyboard(shortcut);
	expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument();
	await user.keyboard("{Escape}");
	// Cross Mantine's real 10ms useFocusReturn delay to catch late focus theft.
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(screen.getByRole("button", { name: "More comparisons" })).toHaveFocus();
});

it("restores the saved opener or falls back to Quick open when More unmounts its contents", async () => {
	serve();
	const user = await start();
	const more = screen.getByRole("button", { name: "More comparisons" });
	await user.click(more);
	await waitFor(() => expect(screen.getByRole("button", { name: "Merge request" })).toHaveFocus());
	await user.keyboard(shortcut);
	await palette();
	await user.keyboard("{Escape}");
	expect(screen.getByRole("button", quick)).toHaveFocus();
	more.focus();
	await user.keyboard("{Meta>}k{/Meta}");
	await palette();
	await user.keyboard("{Escape}");
	expect(more).toHaveFocus();
});

it("ignores modified shortcuts and the open narrow sidebar", async () => {
	vi.stubGlobal("innerWidth", 800);
	serve();
	const user = await start();
	await user.keyboard("{Control>}{Shift>}k{/Shift}{Alt>}k{/Alt}{/Control}");
	expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Show sidebar" }));
	await user.keyboard(shortcut);
	expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Collapse sidebar" })).toHaveFocus();
});

it("dismisses Quick open on history navigation without restoring focus", async () => {
	serve();
	window.history.replaceState({}, "", "/?path=.");
	window.history.pushState({}, "", "/");
	const user = await start();
	const trigger = screen.getByRole("button", quick);
	await user.click(trigger);
	await palette();
	await act(async () => window.history.back());
	await waitFor(() => expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument());
	expect(trigger).not.toHaveFocus();
});

it("opens Issue first and closes even when selecting the current roadmap", async () => {
	const network = serve();
	network.use(
		http.get("http://localhost/api/issues/current/documents", () =>
			Response.json({ status: "none", issue: null, documents: null, stale: false }),
		),
	);
	const user = await start();
	await user.keyboard(shortcut);
	const { dialog } = await palette();
	expect(dialog.getAllByRole("button")[0]).toHaveAccessibleName("Issue");
	await user.keyboard("issu{Enter}");
	await screen.findByRole("button", { name: "Issue", current: "page" });
	expect(location.search).toBe("?view=issue");
	await user.keyboard(shortcut);
	await palette();
	await user.keyboard("{Enter}");
	expect(screen.queryByRole("dialog", quick)).not.toBeInTheDocument();
	expect(location.search).toBe("?view=issue");
});
