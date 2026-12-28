// @vitest-environment jsdom
import type { AnalysisWireNode, GitLabMrIdentity, WorkspaceAnalysis } from "@forge/api-contract";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { fileContentHandler, fileHandler, fileObservation, reviewContextHandlers } from "../Lib/Testing/Testing";

vi.mock(
	"../Components/WorkspaceReview/Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer",
	async () => (await import("../Lib/Testing/Testing")).rendererBoundary(),
);
vi.mock("../Components/WorkspaceReview/Components/MarkdownPreview/Internal/codeHighlight", async () =>
	(await import("../Lib/Testing/Testing")).codeHighlightBoundary(),
);

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup(), () => vi.restoreAllMocks()],
	runCleanup: (finish) => act(finish),
});
const workspaceUrl = "http://localhost/api/workspace";
const analysisUrl = "http://localhost/api/changes/analysis";
const fileUrl = "http://localhost/api/changes/file";
const draftKey = "forge-workspace-review-draft:v1:/fixture";
const current = "Comment on L1";
const before = "Comment on Before L1";
const renamed = `${before} · old/path.ts`;

function node(path: string, extra: Partial<AnalysisWireNode>): AnalysisWireNode {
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
const source = node("app.ts", {
	kind: "renamed",
	from: "old/path.ts",
	renameContentChanged: true,
	base: { path: "old/path.ts", kind: "file", repository: "." },
	current: { path: "app.ts", kind: "file", repository: "." },
	statistics: { added: 1, removed: 1, binary: false },
});
const analysis: WorkspaceAnalysis = {
	root: ".",
	handlers: {},
	codebases: {},
	guidance: { workspace: [], codebases: {} },
	nodes: {
		".": node(".", { children: ["app.ts", "gone.md", "image.bin", "mode.ts"] }),
		"app.ts": source,
		"gone.md": node("gone.md", {
			kind: "deleted",
			base: { path: "gone.md", kind: "file", repository: "." },
			statistics: { added: 0, removed: 1, binary: false },
		}),
		"image.bin": node("image.bin", { kind: "added", statistics: { added: 0, removed: 0, binary: true } }),
		"mode.ts": node("mode.ts", { kind: "modified", statistics: { added: 0, removed: 0, binary: false } }),
	},
};
function identity(root = "/fixture") {
	return Response.json({ workspace: { root, name: root === "/fixture" ? "Sample" : "Other" }, repositories: [] });
}
function serve() {
	return suite.createHttpScenario(
		...reviewContextHandlers(),
		http.get(workspaceUrl, () => identity()),
		http.get(analysisUrl, () => Response.json(analysis)),
		http.get("http://localhost/api/issues/current/documents", () =>
			Response.json({ status: "none", issue: null, documents: null, stale: false }),
		),
		fileHandler(analysis),
		fileContentHandler(analysis, { "gone.md": "# Previous guide\n" }),
	);
}
function open(search = "?path=app.ts") {
	history.replaceState({}, "", `/${search}`);
	render(<App queryClient={suite.createQueryClient()} env="test" />);
}
function saved(): { id: string; text: string }[] {
	const value = localStorage.getItem(draftKey);
	if (!value) throw new Error("Expected a persisted workspace draft");
	return JSON.parse(value).comments;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const editor = (name = current) => screen.getByRole("textbox", { name });
const refresh = () => button("Refresh workspace");
const warning = () =>
	screen.queryAllByRole("status").find((status) => /memory|checkout/i.test(status.textContent ?? ""));

it("edits inline drafts, resumes unfinished work without taking focus and offers comments only on source", async () => {
	serve();
	const user = userEvent.setup();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	open();
	await screen.findByRole("heading", { name: "Sample" });
	await user.click(await screen.findByRole("button", { name: current }));
	const field = editor();
	expect(field).toHaveFocus();
	await user.keyboard(" check ");
	const shortcut = { key: "~", code: "Backquote", shiftKey: true };
	fireEvent.keyDown(window, shortcut);
	expect(copy).not.toHaveBeenCalled();
	expect(saved()).toMatchObject([
		{
			comparison: { kind: "working-changes" },
			path: "app.ts",
			side: "current",
			line: 1,
			quote: "new app.ts 0",
			mode: "unified",
			text: " check ",
			editing: true,
		},
	]);
	await user.clear(field);
	expect(editor()).toBe(field);
	expect(field).toHaveFocus();
	expect(localStorage.getItem(draftKey)).toBeNull();
	await user.keyboard("check");
	await user.click(button("Done"));
	expect(button(current)).toHaveFocus();
	fireEvent.keyDown(window, shortcut);
	expect(copy).toHaveBeenCalledWith("app.ts");
	const preview = () => button(/Draft.*L1.*check/);
	await user.click(preview());
	expect(editor()).toHaveValue("check");
	fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true, isComposing: true });
	expect(editor()).toHaveFocus();
	await user.keyboard("{Control>}{Enter}{/Control}");
	await user.click(preview());
	await user.keyboard("{Escape}");
	await user.click(preview());
	await user.click(button("Remove"));
	expect(button(current)).toHaveFocus();
	expect(localStorage.getItem(draftKey)).toBeNull();

	await user.click(button("Split"));
	await user.click(button(before));
	expect(editor(renamed)).toHaveFocus();
	await user.keyboard("unfinished");
	expect(saved()).toMatchObject([
		{ path: "app.ts", basePath: "old/path.ts", side: "base", mode: "split", quote: "old app.ts 0", editing: true },
	]);
	await user.click(button("Issue"));
	await screen.findByText(/Choose an issue in the workspace header/);
	await user.click(button("Changes"));
	expect(await screen.findByRole("textbox", { name: renamed })).toHaveValue("unfinished");
	expect(editor(renamed)).not.toHaveFocus();
	cleanup();
	open("?resume=1");
	expect(await screen.findByRole("textbox", { name: renamed })).toHaveValue("unfinished");
	expect(editor(renamed)).not.toHaveFocus();

	await user.click(button("Select mode.ts"));
	await screen.findByText(/Metadata-only change/);
	expect(screen.queryByRole("button", { name: /^Comment on/ })).toBeNull();
	await user.click(button("Select image.bin"));
	await screen.findByText(/Binary file\. A text diff/);
	expect(screen.queryByRole("button", { name: /^Comment on/ })).toBeNull();
	await user.click(button("View"));
	await user.click(button("Select gone.md"));
	await screen.findByRole("heading", { name: "Previous guide" });
	expect(screen.queryByRole("button", { name: /^Comment on/ })).toBeNull();
	await user.click(button("Markdown"));
	await user.click(await screen.findByRole("button", { name: before }));
	expect(editor(before)).toHaveFocus();
	await user.keyboard("keep{Escape}");
	expect(button(/Draft.*Before L1.*keep/)).toBeVisible();
	expect(saved()).toContainEqual(
		expect.objectContaining({ path: "gone.md", side: "base", mode: "view", quote: "# Previous guide", text: "keep" }),
	);
});

it("merges early edits with a saved MR draft and detaches changed pins and stale working lines on Refresh", async () => {
	const network = serve();
	const user = userEvent.setup();
	const mr = "?comparison=gitlab-mr&repo=.&mr=42&path=app.ts";
	const selection = { kind: "gitlab-mr", repository: ".", iid: 42 } as const;
	let pin: GitLabMrIdentity = { ...selection, versionId: 7, base: "fixture-baseline", head: "head-7" };
	const file = fileObservation(source, analysis);
	if (file.kind !== "text") throw new Error("Expected a text observation");
	const historical = (request: Request) => new URL(request.url).searchParams.get("comparison") === "gitlab-mr";
	network.use(
		http.get(analysisUrl, ({ request }) =>
			Response.json(historical(request) ? { ...analysis, comparison: pin } : analysis),
		),
		http.get(fileUrl, ({ request }) => Response.json(historical(request) ? { ...file, comparison: pin } : file)),
	);
	open(mr);
	await screen.findByRole("heading", { name: "Sample" });
	await user.click(await screen.findByRole("button", { name: current }));
	await user.keyboard("saved{Escape}");
	expect(saved()).toMatchObject([{ comparison: selection, pin, text: "saved" }]);
	cleanup();

	const pending = network.deferResponse();
	network.use(http.get(workspaceUrl, ({ request }) => pending.handle(request)));
	open(mr);
	await user.click(await screen.findByRole("button", { name: before }));
	await user.keyboard("early");
	expect(warning()).toHaveTextContent(/memory/i);
	expect(editor(renamed)).toHaveValue("early");
	expect(screen.queryByRole("button", { name: /Draft.*saved/ })).toBeNull();
	expect(saved()).toMatchObject([{ text: "saved" }]);
	await user.keyboard("{Escape}");
	await user.click(button(current));
	const blank = editor();
	expect(blank).toHaveValue("");
	expect(pending.request).toBeDefined();
	await act(async () => pending.release(identity()));
	await waitFor(() => expect(blank).toHaveValue("saved"));
	expect(blank).toHaveFocus();
	expect(warning()).toBeUndefined();
	expect(button(/Draft.*early/)).toBeVisible();
	expect(saved()).toHaveLength(2);
	expect(saved()).toContainEqual(expect.objectContaining({ pin, text: "early", side: "base" }));

	await user.click(button("Remove"));
	expect(button(current)).toHaveFocus();
	expect(screen.queryByRole("textbox", { name: current })).toBeNull();
	expect(screen.queryByRole("button", { name: /Draft.*saved/ })).toBeNull();
	expect(saved()).toHaveLength(1);
	await user.click(button(current));
	await user.keyboard("saved{Escape}");
	await user.click(button(/Draft.*early/));
	expect(editor(renamed)).toHaveValue("early");

	// Keep the quoted lines identical: only the newly observed revision should detach both notes.
	network.use(http.get(workspaceUrl, () => identity()));
	pin = { ...pin, versionId: 8, head: "head-8" };
	await user.click(refresh());
	await screen.findByText(/Historical observation of saved diff 8/);
	await screen.findByLabelText("Rendered diff text");
	expect(screen.queryByRole("button", { name: /Draft.*saved/ })).toBeNull();
	expect(screen.queryByRole("textbox", { name: renamed })).toBeNull();

	await user.click(button("Changes"));
	await user.click(await screen.findByRole("button", { name: "Select app.ts", pressed: false }));
	await user.click(await screen.findByRole("button", { name: current }));
	await user.keyboard("live{Escape}");
	expect(button(/Draft.*L1.*live/)).toBeVisible();
	const original = saved().find((note) => note.text === "live");
	expect(original).toMatchObject({ id: expect.any(String), quote: "new app.ts 0" });
	network.use(
		http.get(fileUrl, () => Response.json({ ...file, patch: file.patch.replace("+new app.ts 0", "+revised") })),
	);
	await user.click(refresh());
	await waitFor(() => expect(screen.getByLabelText("Rendered diff text")).toHaveTextContent("revised"));
	expect(screen.queryByRole("button", { name: /Draft.*live/ })).toBeNull();
	await user.click(button(current));
	expect(editor()).toHaveValue("");
	await user.keyboard("new");
	const comments = saved();
	expect(comments).toHaveLength(4);
	expect(comments).toContainEqual(original);
	const replacement = comments.find((note) => note.text === "new");
	expect(replacement).toMatchObject({ id: expect.any(String), quote: "revised", side: "current", line: 1 });
	expect(replacement?.id).not.toBe(original?.id);
});

it("keeps drafts usable across views during storage failure but suspends them on a checkout change until reload", async () => {
	const network = serve();
	const user = userEvent.setup();
	const get = vi.spyOn(Storage.prototype, "getItem");
	const remove = vi.spyOn(Storage.prototype, "removeItem");
	const write = Storage.prototype.setItem;
	let unavailable = true;
	const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
		if (unavailable && key === draftKey) throw new DOMException("Full", "QuotaExceededError");
		write.call(this, key, value);
	});
	open();
	await screen.findByRole("heading", { name: "Sample" });
	await user.click(await screen.findByRole("button", { name: current }));
	await user.keyboard("local");
	expect(warning()).toHaveTextContent(/memory/i);
	expect(localStorage.getItem(draftKey)).toBeNull();
	await user.click(button("Issue"));
	await screen.findByText(/Choose an issue in the workspace header/);
	expect(warning()).toHaveTextContent(/memory/i);
	await user.click(button("Changes"));
	const field = await screen.findByRole("textbox", { name: current });
	expect(field).toHaveValue("local");
	unavailable = false;
	await user.type(field, "!");
	expect(saved()).toMatchObject([{ text: "local!" }]);
	expect(warning()).toBeUndefined();
	unavailable = true;
	await user.keyboard("?");
	expect(warning()).toHaveTextContent(/memory/i);
	await user.click(button("Dismiss draft warning"));
	expect(warning()).toBeUndefined();
	expect(editor()).toHaveValue("local!?");

	unavailable = false;
	for (const [root, name] of [
		["/other", "Other"],
		["/fixture", "Sample"],
	] as const) {
		network.use(http.get(workspaceUrl, () => identity(root)));
		await user.click(refresh());
		await screen.findByRole("heading", { name });
		await waitFor(() => expect(refresh()).toBeEnabled());
		await screen.findByLabelText("Rendered diff text");
		expect(warning()).toHaveTextContent(/checkout/i);
		expect(warning()).toHaveTextContent(/reload/i);
		expect(screen.queryByRole("textbox", { name: current })).toBeNull();
		expect(screen.queryByRole("button", { name: /Draft.*local/ })).toBeNull();
	}
	expect([...get.mock.calls, ...set.mock.calls, ...remove.mock.calls].map(([key]) => key)).not.toContain(
		"forge-workspace-review-draft:v1:/other",
	);
	expect(saved()).toMatchObject([{ text: "local!" }]);
});
