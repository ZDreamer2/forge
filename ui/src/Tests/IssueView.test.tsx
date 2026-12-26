// @vitest-environment jsdom
import type { CurrentIssueContext, CurrentIssueDocuments } from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { configurationReloadHandler, reviewContextHandlers, workspaceSummariesHandler } from "../Lib/Testing/Testing";

vi.mock("../Components/WorkspaceReview/Components/MarkdownPreview/Internal/codeHighlight", async () =>
	(await import("../Lib/Testing/Testing")).codeHighlightBoundary(),
);

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});
const current = "http://localhost/api/issues/current";
const docs = `${current}/documents`;
const workspace = "http://localhost/api/workspace";
const first = "plans/42-A";
const second = "plans/43-B";
const issue = (forgeDirectory = first) => ({ forgeDirectory, id: null });
const selected = (directory = first): CurrentIssueContext => ({
	issue: issue(directory),
	status: "selected",
	stale: false,
});
function contextHandlers(context: CurrentIssueContext) {
	return [http.get(current, () => Response.json(context)), workspaceSummariesHandler(context)];
}
const failed = () => new Response(null, { status: 503 });
const identity = () => Response.json({ workspace: { root: "/fixture", name: "Sample" }, repositories: [] });
function available(directory = first, content = "# Roadmap"): Extract<CurrentIssueDocuments, { status: "available" }> {
	return {
		status: "available",
		issue: issue(directory),
		stale: false,
		documents: {
			roadmap: {
				status: "available",
				path: `${directory}/IssueRoadmap.md`,
				content,
				structure: {
					status: "invalid",
					diagnostics: [{ line: 1, message: "Add at least one '- Chunk N: title' item." }],
				},
			},
			spec: { status: "available", path: `${directory}/IssueSpec.md`, content: "# Specification" },
		},
	};
}
function serve() {
	const network = suite.createHttpScenario(...reviewContextHandlers(), http.get(workspace, identity));
	network.use(...contextHandlers(selected()));
	return network;
}
function start(search = "view=issue") {
	history.replaceState({}, "", `/?${search}`);
	const user = userEvent.setup();
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return user;
}
const button = (name: string) => screen.getByRole("button", { name });
const refresh = () => button("Refresh workspace");

it.each([
	"view=other",
	"document=spec",
	"view=issue&view=issue",
	"view=issue&path=x",
	"view=issue&comparison=working-changes",
	"view=issue&document=no",
	"view=issue&document=spec&document=spec",
])("rejects %s without requesting either view", async (search) => {
	serve();
	start(search);
	await screen.findByText("Invalid comparison address.");
	expect(screen.queryByRole("button", { current: "page" })).toBeNull();
});

it("routes exact documents and encoded plans, keeps blocked links operable and traverses history without another read", async () => {
	const network = serve();
	const read = vi.fn(() =>
		Response.json(
			available(
				first,
				`# Roadmap

[Specification](IssueSpec.md) [Other](../other/IssueSpec.md) [Query](?path=x)
[Plan](01-A%20%23/ChunkPlan.md) ![Local](image.png) ![Remote](https://example.com/image)

\`\`\`ts
const ready = true;
\`\`\`

Text[^n]

[^n]: A note`,
			),
		),
	);
	network.use(http.get(docs, read));
	const user = start("view=issue&document=roadmap");
	const link = await screen.findByRole("link", { name: "Specification" });
	expect(link).toHaveAttribute("href", "/?view=issue&document=spec");
	expect(screen.getByRole("link", { name: "Plan" })).toHaveAttribute(
		"href",
		"/?comparison=chunk-plan&planPath=plans%2F42-A%2F01-A+%23%2FChunkPlan.md",
	);
	expect(screen.getByRole("article").querySelector("img")).toBeNull();
	expect(screen.getByRole("article")).toHaveTextContent("Local Remote");
	const back = screen.getByRole("link", { name: "Back to reference 1" });
	expect(back).toHaveAttribute("href", `#${screen.getByRole("link", { name: "1" }).id}`);
	const code = screen.getByText("const ready = true;");
	button("Other").focus();
	await user.keyboard("{Enter}");
	expect(screen.getByText(/Forge cannot open/)).toBeVisible();
	expect(code).toBeInTheDocument();
	await user.click(button("Dismiss"));
	expect(screen.queryByText(/Forge cannot open/)).toBeNull();
	await user.click(button("Query"));
	expect(screen.getByText(/Forge cannot open/)).toBeVisible();
	link.focus();
	await user.keyboard("{Enter}");
	await screen.findByText(`${first}/IssueSpec.md`);
	expect(screen.queryByText(/Forge cannot open/)).toBeNull();
	history.back();
	await screen.findByText(`${first}/IssueRoadmap.md`);
	history.forward();
	await screen.findByText(`${first}/IssueSpec.md`);
	expect(read).toHaveBeenCalledOnce();
});

it("keeps spec-only and missing documents explicit and recovers workspace identity independently", async () => {
	const network = serve();
	const result = available();
	result.documents.roadmap = { status: "missing", path: result.documents.roadmap.path };
	network.use(
		http.get(workspace, failed),
		http.get(docs, () => Response.json(result)),
	);
	const user = start();
	await screen.findByText(/IssueRoadmap.md is missing. Select IssueSpec.md/);
	expect(location.search).toBe("?view=issue");
	expect(screen.queryByText("Specification")).toBeNull();
	network.use(http.get(workspace, identity));
	await user.click(button("Retry workspace"));
	await screen.findByRole("heading", { name: "Sample" });
	await user.click(button("IssueSpec.md"));
	await screen.findByText("Specification");
	result.documents.spec = { status: "missing", path: result.documents.spec.path };
	await user.click(refresh());
	expect(await screen.findByText(/IssueSpec.md is missing/)).not.toHaveTextContent("Select");
});

it("distinguishes no selection, unavailable configuration and inaccessible directory before local retry", async () => {
	const network = serve();
	const none: CurrentIssueContext = { status: "none", issue: null, stale: false };
	network.use(
		...contextHandlers(none),
		http.get(docs, () => Response.json({ ...none, documents: null })),
	);
	const user = start();
	await screen.findByText(/Choose an issue in the workspace header/);
	const unavailable: CurrentIssueContext = { status: "unavailable", issue: null, stale: true };
	network.use(
		...contextHandlers(unavailable),
		http.get(docs, () => Response.json({ ...unavailable, documents: null })),
	);
	await user.click(refresh());
	await screen.findByText(/Current issue unavailable. Use Refresh workspace/);
	network.use(
		...contextHandlers(selected()),
		http.get(docs, () => Response.json({ ...available(), status: "unlistable", documents: null })),
	);
	await waitFor(() => expect(refresh()).toBeEnabled());
	await user.click(refresh());
	await screen.findByText(/Cannot read the issue directory/);
	const result = available();
	result.documents.spec = {
		status: "unreadable",
		path: result.documents.spec.path,
		reason: "too_large",
		limitBytes: 1048576,
	};
	network.use(http.get(docs, () => Response.json(result)));
	await user.click(button("Retry issue documents"));
	await screen.findByText("Roadmap");
	await user.click(button("IssueSpec.md"));
	await screen.findByText(/1048576 bytes/);
});

it.each(["header", "documents"])(
	"withholds mismatched text after a failed %s read until both agree",
	async (failure) => {
		const network = serve();
		network.use(http.get(docs, () => Response.json(available())));
		const user = start();
		await screen.findByText("Roadmap");
		network.use(
			workspaceSummariesHandler(selected(failure === "header" ? first : second)),
			http.get(current, failure === "header" ? failed : () => Response.json(selected(second))),
			http.get(docs, failure === "documents" ? failed : () => Response.json(available(second, "# Replacement"))),
		);
		await user.click(refresh());
		await screen.findByText(/Use Refresh workspace to update both/);
		expect(screen.queryByRole("article")).toBeNull();
		expect(screen.queryByText("Retry issue documents")).toBeNull();
		network.use(
			...contextHandlers(selected(second)),
			http.get(docs, () => Response.json(available(second, "# Replacement"))),
		);
		await waitFor(() => expect(refresh()).toBeEnabled());
		await user.click(refresh());
		await screen.findByText("Replacement");
		expect(screen.getByRole("status", { name: "Current issue" })).toHaveTextContent(second);
	},
);

it("keeps readable content and reload staleness through document retry", async () => {
	const network = serve();
	network.use(
		http.get(docs, () => Response.json(available())),
		http.post("http://localhost/api/configuration/reload", failed),
	);
	const user = start();
	await screen.findByText("Roadmap");
	const failure = vi.fn(failed);
	network.use(
		http.get(docs, failure),
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json({ root: ".", nodes: {}, handlers: {}, codebases: {}, guidance: { workspace: [], codebases: {} } }),
		),
	);
	await user.click(refresh());
	await screen.findByText(/Issue documents may be stale/);
	expect(screen.getByText("Roadmap")).toBeVisible();
	await user.click(button("Changes"));
	await screen.findByRole("button", { name: "Changes", current: "page" });
	await user.click(button("Issue"));
	await screen.findByText("Retry issue documents");
	expect(failure).toHaveBeenCalledOnce();
	network.use(http.get(docs, () => Response.json(available(first, "# Recovered"))));
	await user.click(button("Retry issue documents"));
	await screen.findByText("Recovered");
	expect(screen.getByText(/Issue documents may be stale/)).toBeVisible();
	network.use(http.get(docs, failure));
	await waitFor(() => expect(refresh()).toBeEnabled());
	await user.click(refresh());
	await screen.findByText("Retry issue documents");
	await user.click(button("Changes"));
	await screen.findByRole("button", { name: "Changes", current: "page" });
	const updated = vi.fn(() => Response.json(available(first, "# After inactive refresh")));
	network.use(configurationReloadHandler(), http.get(docs, updated));
	await waitFor(() => expect(refresh()).toBeEnabled());
	await user.click(refresh());
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(updated).not.toHaveBeenCalled();
	await user.click(button("Issue"));
	await screen.findByText("After inactive refresh");
	expect(screen.queryByText(/Issue documents may be stale/)).toBeNull();
});

it.each(["Refresh", "switch"])("finishes an abandoned %s on return and reuses ordinary visits", async (action) => {
	const network = serve();
	const pending = network.deferResponse();
	const read = vi.fn(() => Response.json(available()));
	let directory = first;
	network.use(
		workspaceSummariesHandler(() => selected(directory)),
		http.get(current, () => Response.json(selected(directory))),
		http.get(docs, read),
		http.get("http://localhost/api/changes/analysis", () =>
			Response.json({ root: ".", nodes: {}, handlers: {}, codebases: {}, guidance: { workspace: [], codebases: {} } }),
		),
		http.get("http://localhost/api/issues/choices", () =>
			Response.json({ status: "available", plansDirectory: "plans", entries: [issue(second)] }),
		),
		http.put(current, () => {
			directory = second;
			return Response.json(selected(directory));
		}),
	);
	const user = start();
	await screen.findByText("Roadmap");
	await user.click(button("Changes"));
	await screen.findByRole("button", { name: "Changes", current: "page" });
	await user.click(button("Issue"));
	await screen.findByText("Roadmap");
	expect(read).toHaveBeenCalledOnce();
	network.use(http.get(docs, ({ request }) => pending.handle(request)));
	if (action === "Refresh") await user.click(refresh());
	else {
		await user.click(button(`Switch current issue: ${first}`));
		await user.click(await screen.findByRole("button", { name: second }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(screen.queryByText("Roadmap")).toBeNull();
	}
	await waitFor(() => expect(pending.request).toBeDefined());
	await user.click(button("Changes"));
	await waitFor(() => expect(pending.request?.signal.aborted).toBe(true));
	network.use(http.get(docs, () => Response.json(available(action === "Refresh" ? first : second, "# Updated"))));
	await user.click(button("Issue"));
	await screen.findByText("Updated");
});

it("retires an unfinished Changes analysis so Issue can refresh immediately", async () => {
	const network = serve();
	const pending = network.deferResponse();
	const analysis = vi.fn(({ request }: { request: Request }) => pending.handle(request));
	network.use(
		http.get("http://localhost/api/changes/analysis", analysis),
		http.get(docs, () => Response.json(available())),
	);
	const user = start("");
	await waitFor(() => expect(pending.request).toBeDefined());
	await user.click(button("Issue"));
	await screen.findByText("Roadmap");
	await waitFor(() => expect(refresh()).toBeEnabled());
	expect(pending.request?.signal.aborted).toBe(true);
	network.use(http.get(docs, () => Response.json(available(first, "# Fresh roadmap"))));
	await user.click(refresh());
	await screen.findByText("Fresh roadmap");
	expect(analysis).toHaveBeenCalledOnce();
});
