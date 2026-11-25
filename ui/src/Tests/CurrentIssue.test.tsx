// @vitest-environment jsdom
import type { CurrentIssueContext, WorkspaceAnalysis } from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { configurationReloadResult, reviewContextHandlers } from "../Lib/Testing/Testing";

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup(), () => vi.restoreAllMocks()],
	runCleanup: (finish) => act(finish),
});
const analysis: WorkspaceAnalysis = {
	root: ".",
	nodes: {},
	codebases: {},
	handlers: {},
	guidance: { workspace: [], codebases: {} },
};
function handlers() {
	return [
		...reviewContextHandlers(),
		http.get("http://localhost/api/workspace", () =>
			Response.json({ workspace: { root: "/fixture", name: "Devbox" }, repositories: [] }),
		),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
	];
}
function currentIssue() {
	return screen.getByRole("status", { name: "Current issue" });
}
function start() {
	render(<App queryClient={suite.createQueryClient()} env="test" />);
}

it("shows the server directory as literal nonlinked text and refreshes configuration before context, independently of analysis", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	let directory = "plans/42-Example";
	const requests: string[] = [];
	network.use(
		http.get("http://localhost/api/issues/current", () => {
			requests.push("issue");
			return Response.json({ status: "selected", issue: { id: "42", forgeDirectory: directory }, stale: false });
		}),
		http.post("http://localhost/api/configuration/reload", async ({ request }) => {
			expect(request.headers.get("content-type")).toBe("application/json");
			expect(await request.json()).toEqual({});
			requests.push("reload");
			directory = "/external/<img src=x>/99-Changed";
			return Response.json(configurationReloadResult());
		}),
	);
	start();
	await waitFor(() => expect(currentIssue()).toHaveTextContent(directory));
	expect(within(currentIssue()).queryByRole("link")).not.toBeInTheDocument();
	expect(currentIssue()).not.toHaveTextContent("42 ·");
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	network.use(http.get("http://localhost/api/changes/analysis", () => new Response(null, { status: 500 })));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(currentIssue()).toHaveTextContent(directory));
	expect(requests).toEqual(["issue", "reload", "issue"]);
	expect(currentIssue().querySelector("img")).toBeNull();
	expect(await screen.findByRole("button", { name: "Retry changes" })).toBeEnabled();
});

it("retains usable context with a stale marker after reload/read failures and recovers on Refresh", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	let context: CurrentIssueContext = {
		status: "selected",
		issue: { id: null, forgeDirectory: "plans/custom" },
		stale: false,
	};
	network.use(http.get("http://localhost/api/issues/current", () => Response.json(context)));
	start();
	await waitFor(() => expect(currentIssue()).toHaveTextContent("plans/custom"));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	network.use(http.post("http://localhost/api/configuration/reload", () => new Response(null, { status: 500 })));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(currentIssue()).toHaveTextContent("plans/custom(stale)"));
	expect(screen.queryByRole("button", { name: "Retry changes" })).not.toBeInTheDocument();
	network.use(
		http.post("http://localhost/api/configuration/reload", () =>
			Response.json(
				configurationReloadResult({
					currentIssue: {
						status: "rejected",
						source: { scope: "workspace", path: "/fixture/state.json", provenance: "file" },
						retainedPriorValue: true,
						diagnostic: "Invalid selection",
					},
				}),
			),
		),
	);
	context = { ...context, stale: true };
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(currentIssue()).toHaveTextContent("(stale)");
	context = { ...context, stale: false };
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(currentIssue()).not.toHaveTextContent("(stale)"));
	network.use(http.get("http://localhost/api/issues/current", () => new Response(null, { status: 503 })));
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(currentIssue()).toHaveTextContent("plans/custom(stale)");
	network.use(http.get("http://localhost/api/issues/current", () => Response.json(context)));
	context = { status: "none", issue: null, stale: false };
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(currentIssue()).toHaveTextContent("No current issue"));
	expect(currentIssue()).not.toHaveTextContent("stale");
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled();
});

it("distinguishes unavailable context from no selection and isolates it from review", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	network.use(
		http.get("http://localhost/api/issues/current", () =>
			Response.json({ status: "unavailable", issue: null, stale: true }),
		),
	);
	start();
	await waitFor(() => expect(currentIssue()).toHaveTextContent("Current issue unavailable"));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(screen.queryByRole("button", { name: "Retry changes" })).not.toBeInTheDocument();
	network.use(
		http.get("http://localhost/api/issues/current", () => Response.json({ status: "none", issue: null, stale: false })),
	);
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(currentIssue()).toHaveTextContent("No current issue"));
});
