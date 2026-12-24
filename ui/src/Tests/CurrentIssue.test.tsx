// @vitest-environment jsdom
import type { ChunkPlanCatalog, CurrentIssueContext, IssueChoices, WorkspaceAnalysis } from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { configurationReloadResult, reviewContextHandlers, workspaceSummariesHandler } from "../Lib/Testing/Testing";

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
		workspaceSummariesHandler(() => selected(directory)),
		http.get("http://localhost/api/issues/current", () => {
			requests.push("issue");
			return Response.json(selected(directory));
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
	network.use(
		workspaceSummariesHandler(() => context),
		http.get("http://localhost/api/issues/current", () => Response.json(context)),
	);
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
	let context: CurrentIssueContext = { status: "unavailable", issue: null, stale: true };
	network.use(
		workspaceSummariesHandler(() => context),
		http.get("http://localhost/api/issues/current", () => Response.json(context)),
	);
	start();
	await waitFor(() => expect(currentIssue()).toHaveTextContent("Current issue unavailable"));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(screen.queryByRole("button", { name: "Retry changes" })).not.toBeInTheDocument();
	context = { status: "none", issue: null, stale: false };
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(currentIssue()).toHaveTextContent("No current issue"));
});

const oldIssue = "plans/Dev/42-Old";
const nextIssue = "plans/Dev/42-New";
const choices: IssueChoices = {
	status: "available",
	plansDirectory: "plans/Dev",
	entries: [{ forgeDirectory: nextIssue }, { forgeDirectory: oldIssue }],
};

function selected(forgeDirectory: string): CurrentIssueContext {
	return { status: "selected", issue: { id: "42", forgeDirectory }, stale: false };
}

function planCatalog(forgeDirectory: string): ChunkPlanCatalog {
	const planPath = `${forgeDirectory}/01-Preview/ChunkPlan.md`;
	return {
		status: "available",
		issue: { id: "42", forgeDirectory },
		stale: false,
		entries: [{ planPath, name: "Preview", chunkNumber: "1" }],
		defaultPlanPath: planPath,
	};
}

async function openPlans(user: ReturnType<typeof userEvent.setup>) {
	await user.click(await screen.findByRole("button", { name: "More comparisons" }));
	await user.click(await screen.findByRole("button", { name: "All ChunkPlans" }));
}
function catalog() {
	return within(screen.getByRole("region", { name: "ChunkPlans in the current issue" }));
}

it("loads choices only on activation and applies a dismissed retry without closing a newer invocation", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	const choiceRead = network.deferResponse();
	const successfulRetry = network.deferResponse();
	let directory = oldIssue;
	let choiceReads = 0;
	let saves = 0;
	network.use(
		workspaceSummariesHandler(() => selected(directory)),
		http.get("http://localhost/api/issues/current", () => Response.json(selected(directory))),
		http.get("http://localhost/api/issues/choices", ({ request }) =>
			++choiceReads === 1 ? choiceRead.handle(request) : Response.json(choices),
		),
		http.get("http://localhost/api/issues/current/chunk-plans", () => Response.json(planCatalog(directory))),
		http.put("http://localhost/api/issues/current", ({ request }) =>
			++saves === 1 ? new Response(null, { status: 500 }) : successfulRetry.handle(request),
		),
	);
	start();

	const trigger = await screen.findByRole("button", { name: `Switch current issue: ${oldIssue}` });
	await user.hover(trigger);
	await act(async () => trigger.focus());
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(choiceReads).toBe(0);
	await user.keyboard("{Enter}");
	const dialog = await screen.findByRole("dialog", { name: "Switch current issue" });
	expect(within(dialog).getByRole("status")).toHaveTextContent("Loading issue choices");
	await act(async () => choiceRead.release(Response.json(choices)));

	const target = await within(dialog).findByRole("button", { name: nextIssue });
	expect(within(dialog).getByText("plans/Dev/")).toBeVisible();
	expect(within(dialog).getByRole("button", { name: oldIssue })).toHaveAttribute("aria-current", "true");
	expect(target).not.toHaveAttribute("aria-current");
	expect(saves).toBe(0);
	await user.click(target);
	expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not confirm the save");
	expect(within(dialog).getByRole("alert")).toHaveTextContent(nextIssue);
	expect(within(dialog).getByRole("alert")).toHaveTextContent("Refresh workspace");
	expect(currentIssue()).toHaveTextContent(oldIssue);
	expect(saves).toBe(1);

	await user.click(within(dialog).getByRole("button", { name: "Retry" }));
	await waitFor(() => expect(successfulRetry.request).toBeDefined());
	expect(await successfulRetry.request?.clone().json()).toEqual({ forgeDirectory: nextIssue });
	expect(within(dialog).getByRole("status")).toHaveTextContent(`Saving ${nextIssue}`);
	expect(target).toBeDisabled();
	await user.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	await waitFor(() => expect(trigger).toHaveFocus());
	expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeDisabled();
	expect(currentIssue()).toHaveTextContent(oldIssue);

	await user.keyboard(" ");
	const reopened = await screen.findByRole("dialog", { name: "Switch current issue" });
	await within(reopened).findByRole("button", { name: nextIssue });
	expect(choiceReads).toBe(2);
	expect(within(reopened).queryByRole("alert")).not.toBeInTheDocument();
	directory = nextIssue;
	await act(async () => successfulRetry.release(Response.json(selected(directory))));
	await waitFor(() => expect(currentIssue()).toHaveTextContent(nextIssue));
	expect(reopened).toBeVisible();
	expect(within(reopened).getByRole("button", { name: nextIssue })).toHaveAttribute("aria-current", "true");
	expect(saves).toBe(2);
	await user.click(within(reopened).getByRole("button", { name: "Cancel" }));
	await openPlans(user);
	expect(
		await catalog().findByRole("button", { name: `Chunk 1: Preview · ${nextIssue}/01-Preview/ChunkPlan.md` }),
	).toBeVisible();
});

it("retires a previous issue's catalog retry and keeps failed reconciliation in the catalog", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	const obsolete = network.deferResponse();
	const followUp = network.deferResponse();
	const retryURL = "http://localhost/api/issues/current/chunk-plans";
	let directory = oldIssue;
	network.use(
		workspaceSummariesHandler(() => selected(directory)),
		http.get("http://localhost/api/issues/current", () => Response.json(selected(directory))),
		http.get("http://localhost/api/issues/choices", () => Response.json(choices)),
		http.get(retryURL, () => Response.json(planCatalog(oldIssue))),
		http.put("http://localhost/api/issues/current", () => {
			directory = nextIssue;
			return Response.json(selected(directory));
		}),
	);
	start();

	await openPlans(user);
	const oldRow = `Chunk 1: Preview · ${oldIssue}/01-Preview/ChunkPlan.md`;
	expect(await catalog().findByRole("button", { name: oldRow })).toBeVisible();
	network.use(http.get(retryURL, ({ request }) => obsolete.handle(request)));
	await user.click(catalog().getByRole("button", { name: "Retry ChunkPlans" }));
	await waitFor(() => expect(obsolete.request).toBeDefined());
	await user.keyboard("{Escape}");
	network.use(http.get(retryURL, ({ request }) => followUp.handle(request)));
	await user.click(screen.getByRole("button", { name: `Switch current issue: ${oldIssue}` }));
	const dialog = await screen.findByRole("dialog", { name: "Switch current issue" });
	await user.click(await within(dialog).findByRole("button", { name: nextIssue }));
	await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	expect(currentIssue()).toHaveTextContent(nextIssue);
	await waitFor(() => expect(obsolete.request?.signal.aborted).toBe(true));
	await waitFor(() => expect(followUp.request).toBeDefined());

	await openPlans(user);
	expect(await screen.findByText("Loading ChunkPlans…")).toBeVisible();
	expect(screen.getByRole("button", { name: "ChunkPlan" })).toBeDisabled();
	expect(catalog().queryByRole("button", { name: oldRow })).not.toBeInTheDocument();
	await act(async () => followUp.release(new Response(null, { status: 503 })));
	expect(await screen.findByText("Could not load ChunkPlans.")).toBeVisible();
	expect(screen.getByRole("button", { name: "ChunkPlan" })).toBeDisabled();
	expect(catalog().queryByRole("button", { name: oldRow })).not.toBeInTheDocument();
	expect(currentIssue()).toHaveTextContent(nextIssue);
	expect(currentIssue()).not.toHaveTextContent("stale");
	network.use(http.get(retryURL, () => Response.json(planCatalog(nextIssue))));
	await user.click(catalog().getByRole("button", { name: "Retry ChunkPlans" }));
	expect(
		await catalog().findByRole("button", { name: `Chunk 1: Preview · ${nextIssue}/01-Preview/ChunkPlan.md` }),
	).toBeVisible();
	expect(screen.queryByText("Could not load ChunkPlans.")).not.toBeInTheDocument();
});

it("distinguishes empty and unavailable choices and shows a confirmed selection rejection", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	const choicesUrl = "http://localhost/api/issues/choices";
	network.use(
		http.get(choicesUrl, () => Response.json({ ...choices, entries: [] })),
		http.put("http://localhost/api/issues/current", () => new Response(null, { status: 400 })),
	);
	start();
	const trigger = await screen.findByRole("button", { name: "Switch current issue: No current issue" });
	const open = async () => {
		await user.click(trigger);
		return screen.findByRole("dialog", { name: "Switch current issue" });
	};
	const empty = await open();
	expect(await within(empty).findByText("No issue directories in this plans directory.")).toBeVisible();
	expect(within(empty).getByText("plans/Dev/")).toBeVisible();
	await user.click(within(empty).getByRole("button", { name: "Cancel" }));

	network.use(http.get(choicesUrl, () => Response.json({ status: "unavailable", plansDirectory: null, entries: [] })));
	const unavailable = await open();
	expect(await within(unavailable).findByText("Issue choices are unavailable.")).toBeVisible();
	expect(within(unavailable).queryByText(/Issues in/)).not.toBeInTheDocument();
	await user.click(within(unavailable).getByRole("button", { name: "Cancel" }));

	network.use(http.get(choicesUrl, () => Response.json(choices)));
	const dialog = await open();
	await user.click(await within(dialog).findByRole("button", { name: nextIssue }));
	const rejection = await within(dialog).findByRole("alert");
	expect(rejection).toHaveTextContent(`Could not save ${nextIssue}`);
	expect(rejection).not.toHaveTextContent("Could not confirm");
	expect(within(dialog).getByRole("button", { name: "Retry" })).toBeEnabled();
	expect(currentIssue()).toHaveTextContent("No current issue");
});

it.each(["before", "after"])(
	"preserves exact paths and reconciliation when the view remounts %s acknowledgement",
	async (when) => {
		const user = userEvent.setup();
		const network = suite.createHttpScenario(...handlers());
		const pendingSave = network.deferResponse();
		const catalogRefresh = network.deferResponse();
		const first = "plans/Dev/42-Legacy notes";
		const second = "plans/Dev/42-Legacy  notes ";
		const display = '"plans/Dev/42-Legacy\\u0020\\u0020notes\\u0020"';
		let reads = 0;
		let directory = first;
		network.use(
			workspaceSummariesHandler(() => selected(directory)),
			http.get("http://localhost/api/issues/current", () => Response.json(selected(directory))),
			http.get("http://localhost/api/issues/choices", () =>
				Response.json({ ...choices, entries: [{ forgeDirectory: first }, { forgeDirectory: second }] }),
			),
			http.get("http://localhost/api/issues/current/chunk-plans", ({ request }) =>
				++reads === 1 ? Response.json(planCatalog(first)) : catalogRefresh.handle(request),
			),
			http.put("http://localhost/api/issues/current", ({ request }) => pendingSave.handle(request)),
		);
		const client = suite.createQueryClient();
		const view = render(<App queryClient={client} env="test" />);
		await openPlans(user);
		expect(
			await catalog().findByRole("button", { name: `Chunk 1: Preview · ${first}/01-Preview/ChunkPlan.md` }),
		).toBeVisible();
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: `Switch current issue: ${first}` }));
		const dialog = await screen.findByRole("dialog", { name: "Switch current issue" });
		expect(await within(dialog).findByRole("button", { name: first })).toHaveAttribute("aria-current", "true");
		const choice = within(dialog).getByRole("button", { name: display });
		expect(choice).toHaveAttribute("title", second);
		await user.click(choice);
		await waitFor(() => expect(pendingSave.request).toBeDefined());
		expect(await pendingSave.request?.clone().json()).toEqual({ forgeDirectory: second });
		const refresh = () => screen.getByRole("button", { name: "Refresh workspace" });
		if (when === "before") {
			view.unmount();
			render(<App queryClient={client} env="test" />);
			await user.click(await screen.findByRole("button", { name: `Switch current issue: ${first}` }));
			const reopened = await screen.findByRole("dialog", { name: "Switch current issue" });
			const candidate = await within(reopened).findByRole("button", { name: display });
			expect(candidate).not.toHaveAttribute("aria-current");
			expect(candidate).toBeDisabled();
			expect(within(reopened).getByText("Saving current issue…")).toBeVisible();
			await user.click(within(reopened).getByRole("button", { name: "Cancel" }));
			expect(refresh()).toBeDisabled();
		}
		directory = second;
		await act(async () => pendingSave.release(Response.json(selected(directory))));
		await waitFor(() => expect(catalogRefresh.request).toBeDefined());
		if (when === "after") view.unmount();
		expect(catalogRefresh.request?.signal.aborted).toBe(false);
		await act(async () => catalogRefresh.release(Response.json(planCatalog(second))));
		if (when === "after") render(<App queryClient={client} env="test" />);
		expect(await screen.findByRole("button", { name: `Switch current issue: ${display}` })).toBeVisible();
		await waitFor(() => expect(refresh()).toBeEnabled());
		await openPlans(user);
		expect(
			await catalog().findByRole("button", { name: /Chunk 1: Preview · .*Legacy notes \/01-Preview\/ChunkPlan\.md/ }),
		).toBeVisible();
	},
);

it("keeps issue choices disabled across remount until workspace reload reconciles configuration", async () => {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(...handlers());
	const reload = network.deferResponse();
	const issueRead = network.deferResponse();
	const issueUrl = "http://localhost/api/issues/current";
	network.use(
		workspaceSummariesHandler(selected(oldIssue)),
		http.get(issueUrl, () => Response.json(selected(oldIssue))),
		http.get("http://localhost/api/issues/choices", () => Response.json(choices)),
		http.post("http://localhost/api/configuration/reload", ({ request }) => reload.handle(request)),
	);
	const client = suite.createQueryClient();
	const view = render(<App queryClient={client} env="test" />);
	const refresh = () => screen.getByRole("button", { name: "Refresh workspace" });
	await waitFor(() => expect(refresh()).toBeEnabled());
	await user.click(refresh());
	await waitFor(() => expect(reload.request).toBeDefined());
	view.unmount();
	render(<App queryClient={client} env="test" />);
	await user.click(await screen.findByRole("button", { name: `Switch current issue: ${oldIssue}` }));
	const dialog = await screen.findByRole("dialog", { name: "Switch current issue" });
	const candidate = await within(dialog).findByRole("button", { name: nextIssue });
	expect(candidate).toBeDisabled();
	expect(within(dialog).queryByText(/Saving/)).not.toBeInTheDocument();

	network.use(http.get(issueUrl, ({ request }) => issueRead.handle(request)));
	await act(async () => reload.release(Response.json(configurationReloadResult())));
	await waitFor(() => expect(issueRead.request).toBeDefined());
	expect(candidate).toBeDisabled();
	await act(async () => issueRead.release(Response.json(selected(oldIssue))));
	await waitFor(() => expect(candidate).toBeEnabled());
});
