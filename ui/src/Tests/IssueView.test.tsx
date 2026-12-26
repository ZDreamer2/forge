// @vitest-environment jsdom
import type {
	CurrentIssueContext,
	CurrentIssueDocuments,
	RoadmapDetailNode,
	RoadmapRootNode,
	RoadmapStructure,
} from "@forge/api-contract";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
function available(
	directory = first,
	content = "# Roadmap",
	structure: RoadmapStructure = {
		status: "invalid",
		diagnostics: [{ line: 1, message: "Add at least one '- Chunk N: title' item." }],
	},
): Extract<CurrentIssueDocuments, { status: "available" }> {
	return {
		status: "available",
		issue: issue(directory),
		stale: false,
		documents: {
			roadmap: {
				status: "available",
				path: `${directory}/IssueRoadmap.md`,
				content,
				structure,
			},
			spec: { status: "available", path: `${directory}/IssueSpec.md`, content: "# Specification" },
		},
	};
}
function validRoadmap(directory = first, heading = "Roadmap") {
	const detail = (line: number, text: string, ...children: RoadmapDetailNode[]): RoadmapDetailNode => ({
		kind: "detail",
		line,
		text,
		children,
	});
	let nested: RoadmapRootNode = {
		kind: "chunk",
		line: 15,
		number: 99,
		status: "planned",
		title: "Archive",
		details: [],
	};
	for (let depth = 6; depth >= 2; depth--) {
		nested = { kind: "group", line: depth + 8, title: `Level ${depth}`, children: [nested] };
	}
	const result = available(
		directory,
		`# ${heading}

Rollout **notes**

- Group: Release
  - Before launch
    - Check access
  - Chunk 1000 (DONE): Deploy
    - Publish build
  - Group: Level 2
    - Group: Level 3
      - Group: Level 4
        - Group: Level 5
          - Group: Level 6
            - Chunk 99: Archive
  - After launch
- Chunk 1001: Audit
- Chunk 1: Monitor
  - Watch logs
  - [Specification](IssueSpec.md)
  - [Outside](../other.md)
  - ![Diagram](diagram.png)`,
		{
			status: "valid",
			intro: ["Rollout **notes**"],
			items: [
				{
					kind: "group",
					title: "Release",
					line: 5,
					children: [
						detail(6, "Before launch", detail(7, "Check access")),
						{
							kind: "chunk",
							line: 8,
							number: 1000,
							status: "done",
							title: "Deploy",
							details: [detail(9, "Publish build")],
						},
						nested,
						detail(16, "After launch"),
					],
				},
				{ kind: "chunk", line: 17, number: 1001, status: "planned", title: "Audit", details: [] },
				{
					kind: "chunk",
					line: 18,
					number: 1,
					status: "planned",
					title: "Monitor",
					details: [detail(19, "Watch logs")],
				},
			],
		},
	);
	result.documents.spec = {
		status: "available",
		path: result.documents.spec.path,
		content: "[Elsewhere](../other.md)",
	};
	return result;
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

it("keeps independent schema disclosures through Markdown and Refresh but resets them across documents and issues", async () => {
	const network = serve();
	let directory = first;
	let heading = "Roadmap";
	network.use(
		workspaceSummariesHandler(() => selected(directory)),
		http.get(current, () => Response.json(selected(directory))),
		http.get(docs, () => Response.json(validRoadmap(directory, heading))),
		http.get("http://localhost/api/issues/choices", () =>
			Response.json({ status: "available", plansDirectory: "plans", entries: [issue(second)] }),
		),
		http.put(current, () => {
			directory = second;
			return Response.json(selected(directory));
		}),
	);
	const user = start();
	const deploy = () => screen.getByRole("button", { name: /Deploy/ });
	const monitor = () => screen.getByRole("button", { name: /Monitor/ });
	await screen.findByRole("button", { name: "Schema", pressed: true });
	expect(button("Markdown")).toHaveAttribute("aria-pressed", "false");
	const main = screen.getByRole("main");
	expect(main).toHaveTextContent(
		/Rollout notes.*Release.*Before launch.*Check access.*1000.*Deploy.*Archive.*After launch.*1001.*Audit.*01.*Monitor/,
	);
	expect(screen.getByText("Before launch").closest("li")).toHaveTextContent("Check access");
	expect(screen.getByRole("heading", { level: 2, name: "Release" })).toBeVisible();
	expect(screen.getByRole("heading", { level: 3, name: "Level 2" })).toBeVisible();
	expect(screen.getByRole("heading", { level: 6, name: "Level 6" })).toBeVisible();
	expect(within(deploy()).getByLabelText("Done")).toBeVisible();
	expect(within(deploy()).getByText("1000")).toBeVisible();
	expect(within(monitor()).getByLabelText("Planned")).toBeVisible();
	expect(within(monitor()).getByText("01")).toBeVisible();
	expect(screen.getByText("99")).toBeVisible();
	expect(screen.queryByRole("button", { name: /Archive/ })).toBeNull();
	expect(deploy()).toHaveAttribute("aria-expanded", "false");
	expect(monitor()).toHaveAttribute("aria-expanded", "false");
	expect(main).not.toHaveTextContent(/Watch logs|Publish build/);
	await user.click(deploy());
	await user.click(monitor());
	expect(screen.getByText("Publish build")).toBeVisible();
	expect(screen.getByText("Watch logs")).toBeVisible();
	await user.click(deploy());
	expect(screen.queryByText("Publish build")).toBeNull();
	expect(monitor()).toHaveAttribute("aria-expanded", "true");
	expect(main).not.toHaveTextContent(/Specification|Outside/);

	await user.click(button("Markdown"));
	expect(button("Markdown")).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByRole("link", { name: "Specification" })).toHaveAttribute("href", "/?view=issue&document=spec");
	expect(main).toHaveTextContent("Diagram");
	expect(main.querySelector("img")).toBeNull();
	await user.click(button("Outside"));
	expect(screen.getByText(/Forge cannot open/)).toBeVisible();
	await user.click(button("Schema"));
	expect(screen.queryByText(/Forge cannot open/)).toBeNull();
	expect(screen.getByText("Watch logs")).toBeVisible();
	await user.click(button("Markdown"));
	heading = "Revised rollout";
	await user.click(refresh());
	await screen.findByRole("heading", { name: heading });
	expect(button("Markdown")).toHaveAttribute("aria-pressed", "true");
	await user.click(button("Schema"));
	expect(screen.getByText("Watch logs")).toBeVisible();
	expect(deploy()).toHaveAttribute("aria-expanded", "false");

	await user.click(button("Markdown"));
	await user.click(button("IssueSpec.md"));
	await user.click(await screen.findByRole("button", { name: "Elsewhere" }));
	expect(screen.getByText(/Forge cannot open/)).toBeVisible();
	expect(screen.queryByRole("button", { name: /^(Schema|Markdown)$/ })).toBeNull();
	await user.click(button("IssueRoadmap.md"));
	await screen.findByRole("button", { name: "Schema", pressed: true });
	expect(monitor()).toHaveAttribute("aria-expanded", "false");
	await user.click(monitor());
	await user.click(button("Markdown"));
	await user.click(button(`Switch current issue: ${first}`));
	await user.click(await screen.findByRole("button", { name: second }));
	await screen.findByText(`${second}/IssueRoadmap.md`);
	expect(button("Schema")).toHaveAttribute("aria-pressed", "true");
	expect(monitor()).toHaveAttribute("aria-expanded", "false");
});

it("targets invalid roadmap lines, rebinds unchanged diagnostics after Refresh and recovers to Schema", async () => {
	const network = serve();
	const invalid = (body: string) =>
		available(first, `- Chunk 2 (WIP):\n  - Valid child\n\nWrapped problem\n${body}`, {
			status: "invalid",
			diagnostics: [
				{ line: 1, message: "Missing title" },
				{ line: 1, message: "Unexpected status" },
				{ line: 5, message: "Invalid continuation" },
				{ line: 7, message: "Unexpected block" },
			],
		});
	let result = invalid("continued here\n\nOriginal block");
	network.use(http.get(docs, () => Response.json(result)));
	const user = start();
	async function reload(next: typeof result) {
		await waitFor(() => expect(refresh()).toBeEnabled());
		result = next;
		await user.click(refresh());
	}
	await screen.findByText("Invalid IssueRoadmap.md");
	expect(screen.queryByRole("button", { name: /^(Schema|Markdown)$/ })).toBeNull();
	expect(screen.getByText("Valid child")).toBeVisible();
	for (const message of ["Missing title", "Unexpected status"]) {
		await user.click(button(`Line 1: ${message}`));
		const target = document.querySelector("[data-invalid-line]:focus");
		expect(target).toHaveTextContent("Chunk 2 (WIP):");
		expect(target?.querySelector("ul")).toBeNull();
	}
	await user.click(button("Line 5: Invalid continuation"));
	const wrapped = screen.getByText(/Wrapped problem continued here/);
	expect(wrapped).toHaveFocus();
	expect(wrapped).toHaveAttribute("data-invalid-line");
	expect(wrapped).toHaveAttribute("tabindex", "-1");
	expect(screen.getByText("Original block")).toHaveAttribute("data-invalid-line");

	await reload(invalid("## Separate line\n\n## Replacement block"));
	const replacement = await screen.findByRole("heading", { name: "Replacement block" });
	const previous = screen.getByText("Wrapped problem");
	expect(previous).not.toHaveAttribute("data-invalid-line");
	expect(previous).not.toHaveAttribute("tabindex");
	await user.click(button("Line 7: Unexpected block"));
	expect(replacement).toHaveAttribute("data-invalid-line");
	expect(replacement).toHaveFocus();

	await reload(available(first, "", { status: "invalid", diagnostics: [{ line: 1, message: "Add a chunk" }] }));
	await screen.findByText(/Add a chunk/);
	expect(screen.getByRole("main")).toHaveTextContent("Line 1: Add a chunk");
	expect(screen.queryByRole("button", { name: /Line 1/ })).toBeNull();
	expect(document.querySelector("[data-invalid-line]")).toBeNull();
	await reload(validRoadmap());
	await user.click(await screen.findByRole("button", { name: "Markdown" }));
	expect(button("Markdown")).toHaveAttribute("aria-pressed", "true");
	await reload(invalid("continued here\n\nOriginal block"));
	await screen.findByText("Invalid IssueRoadmap.md");
	expect(screen.queryByRole("button", { name: /^(Schema|Markdown)$/ })).toBeNull();
	await reload(validRoadmap());
	await screen.findByRole("button", { name: "Schema", pressed: true });
	expect(screen.queryByText("Invalid IssueRoadmap.md")).toBeNull();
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
