// @vitest-environment jsdom
import type { AnalysisWireNode, GitLabMrIdentity, WorkspaceAnalysis } from "@forge/api-contract";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

const trigger = () =>
	within(screen.getByRole("navigation", { name: "Workspace views" })).getByRole("button", { name: "Review" });
const review = () => within(screen.getByRole("dialog", { name: "Review draft" }));
const copyReview = () => review().getByRole("button", { name: "Copy review" });
const instruction = () => review().getByRole("textbox", { name: "Overall instruction" });
const jumpError = /Could not jump/i;
const stale = /Source changed/i;
const jumpBefore = /^Jump to (?=.*(?:app\.ts|old\/path\.ts)).*Before L1/i;
const jumpCurrent = /^Jump to (?!.*Before)(?=.*app\.ts).*1/i;
const jumpDeleted = /^Jump to (?=.*gone\.md).*Before L1/i;
const working = { kind: "working-changes" };
const afterNote = {
	id: "a",
	comparison: working,
	path: "app.ts",
	side: "current",
	line: 1,
	mode: "unified",
	quote: "new app.ts 0",
	text: "after",
};
const beforeNote = {
	...afterNote,
	id: "b",
	side: "base",
	basePath: "old/path.ts",
	mode: "split",
	quote: "old app.ts 0",
	text: "before",
	editing: true,
};
const deletedNote = {
	...afterNote,
	id: "d",
	path: "gone.md",
	side: "base",
	mode: "view",
	quote: "# Previous guide",
	text: "restore",
};
function seed(...comments: (typeof afterNote & { pin?: GitLabMrIdentity })[]) {
	localStorage.setItem(draftKey, JSON.stringify({ version: 1, comments, overallMessage: "" }));
}
async function jump(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
	await user.click(trigger());
	await user.click(review().getByRole("button", { name }));
	expect(screen.queryByRole("dialog")).toBeNull();
}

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

	cleanup();
	const late = network.deferResponse();
	network.use(http.get(workspaceUrl, ({ request }) => late.handle(request)));
	open(mr);
	await screen.findByLabelText("Rendered diff text");
	await user.click(button(before));
	await user.keyboard("early{Escape}");
	await user.click(trigger());
	await user.type(instruction(), "prioritize");
	await user.click(copyReview());
	await review().findByText(/review copied/i);
	await act(async () => late.release(identity()));
	expect(await review().findByDisplayValue("saved")).toBeVisible();
	expect(review().getByDisplayValue("early")).toBeVisible();
	expect(review().queryByText(/review copied/i)).toBeNull();
	expect(instruction()).toHaveValue("prioritize");
	expect(copyReview()).toBeEnabled();
	await user.keyboard("{Escape}");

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
	expect(trigger()).not.toHaveTextContent(/\d|•/);
	await user.click(trigger());
	expect(review().getByText(/reload/i)).toBeVisible();
	expect(instruction()).toBeDisabled();
	expect(copyReview()).toBeDisabled();
	expect(review().queryByDisplayValue("local!?")).toBeNull();
	expect([...get.mock.calls, ...set.mock.calls, ...remove.mock.calls].map(([key]) => key)).not.toContain(
		"forge-workspace-review-draft:v1:/other",
	);
	expect(saved()).toMatchObject([{ text: "local!" }]);
});

it("groups filtered and synthetic citations, keeps blank rows stable and copies without losing the draft", async () => {
	serve();
	const user = userEvent.setup();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	const comparison = { kind: "chunk-plan", planPath: "plans/42/ChunkPlan.md" };
	seed(beforeNote, deletedNote, afterNote, { ...afterNote, id: "p", comparison, text: "plan" });
	open();
	await screen.findByLabelText("Rendered diff text");
	await user.click(button("Code"));
	expect(screen.queryByRole("button", { name: "Select app.ts" })).toBeNull();
	expect(trigger()).toHaveTextContent("4");
	await user.click(trigger());
	const first = review().getByDisplayValue("before");
	await user.clear(first);
	expect(saved()).toHaveLength(3);
	expect(copyReview()).toBeDisabled();
	expect(review().getByRole("button", { name: jumpBefore })).toBeDisabled();
	await user.type(first, "rename");
	expect(
		review()
			.getAllByRole("textbox")
			.filter((field) => field !== instruction())
			.map((field) => (field as HTMLTextAreaElement).value),
	).toEqual(["rename", "after", "restore", "plan"]);
	await user.type(instruction(), "Check all");
	copyReview().focus();
	await user.keyboard("{Control>}k{/Control}{Shift>}[Backquote]{/Shift}");
	expect(screen.queryByRole("dialog", { name: "Quick open" })).toBeNull();
	expect(copyReview()).toHaveFocus();
	expect(copy).not.toHaveBeenCalled();
	await user.click(copyReview());
	expect(await review().findByText(/review copied/i)).toBeVisible();
	expect(copy).toHaveBeenCalledExactlyOnceWith(
		[
			"Review · Sample",
			"Check all",
			"1. old/path.ts (Before L1, renamed to app.ts · Working Changes)\n> old app.ts 0\nrename",
			"2. app.ts:1 (Working Changes)\n> new app.ts 0\nafter",
			"3. gone.md (Before L1 · Working Changes)\n> # Previous guide\nrestore",
			"4. app.ts:1 (Synthetic ChunkPlan · plans/42/ChunkPlan.md)\n> new app.ts 0\nplan",
		].join("\n\n"),
	);
	const pendingCopy = suite.defer<void>({ label: "clipboard", unfinished: { type: "resolve", value: undefined } });
	copy.mockReturnValueOnce(pendingCopy.promise);
	await user.click(copyReview());
	await user.type(first, "!");
	await act(async () => pendingCopy.resolve(undefined));
	expect(review().queryByText(/review copied/i)).toBeNull();
	copy.mockRejectedValueOnce(new Error("denied"));
	await user.click(copyReview());
	expect(await review().findByText(/clipboard unavailable/i)).toBeVisible();
	expect(saved()).toHaveLength(4);
	await user.clear(review().getByDisplayValue("restore"));
	await user.keyboard("{Escape}");
	expect(trigger()).toHaveFocus();
	await user.click(button("Issue"));
	await screen.findByText(/Choose an issue/);
	expect(trigger()).toHaveTextContent("3");
	await user.click(trigger());
	expect(copyReview()).toBeEnabled();
	expect(review().queryByRole("button", { name: jumpDeleted })).toBeNull();
	for (const remove of review().getAllByRole("button", { name: /^Remove comment/ })) await user.click(remove);
	expect(instruction()).toHaveValue("Check all");
	expect(copyReview()).toBeDisabled();
	await act(async () => history.back());
	await screen.findByLabelText("Rendered diff text");
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(trigger()).not.toHaveFocus();
	expect(trigger()).toHaveTextContent("•");
});

it("lands on editors and previews across modes, hydrates omitted lines and falls back only to a readable side", async () => {
	const network = serve();
	const user = userEvent.setup();
	seed({ ...beforeNote, quote: "shared" }, { ...afterNote, quote: "shared" }, deletedNote);
	const reads: string[] = [];
	const file = fileObservation(source, analysis);
	if (file.kind !== "text") throw new Error("Expected a text observation");
	const patch = (omitted: boolean) =>
		file.patch.replace(
			"@@ -1,1 +1,1 @@",
			`${omitted ? "@@ -2,4 +2,4 @@" : "@@ -1,5 +1,5 @@\n shared"}\n two\n three\n four`,
		);
	let partial = false;
	let expansion: "fail" | "ok" | "refuse" = "fail";
	network.use(
		http.get(fileUrl, ({ request }) => {
			const context = new URL(request.url).searchParams.get("context");
			reads.push(context ?? "");
			if (context !== "all") return Response.json({ ...file, patch: patch(partial) });
			if (expansion === "fail") return new Response(null, { status: 503 });
			const complete = { ...file, context: "all", patch: patch(false) };
			return Response.json(
				expansion === "refuse"
					? { ...complete, kind: "unsupported", reason: "too_large", limitBytes: 4194304 }
					: complete,
			);
		}),
		fileContentHandler(analysis, {
			"gone.md": deletedNote.quote,
			"app.ts": "shared\ntwo\nthree\nfour\nnew app.ts 0\n",
		}),
	);
	open("?view=issue");
	await screen.findByRole("heading", { name: "Sample" });
	await jump(user, jumpBefore);
	await waitFor(() => expect(editor(renamed)).toHaveFocus());
	expect(button("Split")).toHaveAttribute("aria-pressed", "true");
	await jump(user, jumpCurrent);
	const preview = () => button(/Draft.*L1.*after/);
	await waitFor(() => expect(preview()).toHaveFocus());
	expect(button("Unified")).toHaveAttribute("aria-pressed", "true");
	await jump(user, jumpBefore);
	await waitFor(() => expect(editor(renamed)).toHaveFocus());
	expect(reads).toEqual(["3"]);
	await user.click(button("Code"));
	await jump(user, jumpDeleted);
	await waitFor(() => expect(button(/Draft.*Before L1.*restore/)).toHaveFocus());
	expect(button("Markdown")).toHaveAttribute("aria-pressed", "true");
	expect(button("Code")).toHaveAttribute("aria-pressed", "false");
	expect(screen.queryByRole("button", { name: "Select gone.md" })).toBeNull();

	partial = true;
	await user.click(button("Code"));
	await user.click(button("Select app.ts"));
	await waitFor(() => expect(screen.getByLabelText("Rendered file text")).toHaveTextContent("shared"));
	await user.click(button("Unified"));
	await user.click(await screen.findByRole("button", { name: "Expand omitted context" }));
	await screen.findByRole("button", { name: "Retry context" });
	expansion = "ok";
	await jump(user, jumpCurrent);
	await waitFor(() => expect(preview()).toHaveFocus());
	expect(reads.slice(-3)).toEqual(["3", "all", "all"]);
	expect(button("Unified")).toHaveAttribute("aria-pressed", "true");
	expansion = "refuse";
	await user.click(refresh());
	await screen.findByRole("button", { name: "Expand omitted context" });
	await jump(user, jumpCurrent);
	await waitFor(() => expect(preview()).toHaveFocus());
	expect(button("View")).toHaveAttribute("aria-pressed", "true");
	await jump(user, jumpBefore);
	expect(await screen.findByText(jumpError)).toBeVisible();
	expect(button("Split")).toHaveAttribute("aria-pressed", "true");
	expect(reads.slice(-3)).toEqual(["all", "3", "all"]);
});

it("waits for Refresh, cancels interrupted jumps and consumes load and render failures before retry", async () => {
	const network = serve();
	const user = userEvent.setup();
	seed(beforeNote);
	const valid = fileObservation(source, analysis);
	if (valid.kind !== "text") throw new Error("Expected a text observation");
	const unavailable = () => new Response(null, { status: 503 });
	const dismiss = async () => {
		expect(await screen.findByText(jumpError)).toBeVisible();
		await user.click(button(/Dismiss.*jump/i));
		expect(screen.queryByText(jumpError)).toBeNull();
	};
	network.use(http.get(analysisUrl, unavailable));
	open("?view=issue");
	await screen.findByRole("heading", { name: "Sample" });
	await jump(user, jumpBefore);
	await screen.findByRole("button", { name: "Retry changes" });
	await dismiss();
	network.use(http.get(analysisUrl, () => Response.json(analysis)));
	await user.click(button("Retry changes"));
	await screen.findByRole("textbox", { name: renamed });
	expect(editor(renamed)).not.toHaveFocus();

	const pending = network.deferResponse();
	network.use(
		http.get(analysisUrl, ({ request }) => pending.handle(request)),
		http.get(fileUrl, () => Response.json({ ...valid, patch: valid.patch.replace("-old app.ts 0", "-replacement") })),
	);
	await user.click(refresh());
	await waitFor(() => expect(pending.request).toBeDefined());
	await jump(user, jumpBefore);
	expect(editor(renamed)).not.toHaveFocus();
	expect(screen.queryByText(jumpError)).toBeNull();
	await act(async () => pending.release(Response.json(analysis)));
	await waitFor(() => expect(screen.getByLabelText("Rendered diff text")).toHaveTextContent("replacement"));
	await dismiss();

	const deferred = network.deferResponse();
	network.use(
		http.get(analysisUrl, () => Response.json(analysis)),
		http.get(fileUrl, ({ request }) => deferred.handle(request)),
	);
	await user.click(button("Issue"));
	await jump(user, jumpBefore);
	await waitFor(() => expect(deferred.request).toBeDefined());
	network.use(fileHandler(analysis));
	await user.click(button("Select mode.ts"));
	await screen.findByText(/Metadata-only change/);
	await waitFor(() => expect(deferred.request?.signal.aborted).toBe(true));
	await user.click(button("Select app.ts"));
	expect(await screen.findByRole("textbox", { name: renamed })).not.toHaveFocus();
	await user.click(button("Issue"));
	expect(screen.queryByText(jumpError)).toBeNull();
	const loading = network.deferResponse();
	network.use(http.get(fileUrl, ({ request }) => loading.handle(request)));
	await jump(user, jumpBefore);
	await waitFor(() => expect(loading.request).toBeDefined());
	await user.click(trigger());
	await user.type(instruction(), "keep");
	await act(async () => loading.release(Response.json(valid)));
	await screen.findByLabelText("Rendered diff text");
	expect(instruction()).toHaveFocus();
	await user.keyboard(" typing{Escape}");
	expect(editor(renamed)).toHaveValue("before");
	expect(trigger()).toHaveFocus();
	await user.click(button("Issue"));
	network.use(http.get(fileUrl, unavailable));
	await jump(user, jumpBefore);
	await screen.findByRole("button", { name: "Retry file" });
	await dismiss();

	const report = vi.spyOn(console, "error").mockImplementation(() => {});
	network.use(
		http.get(fileUrl, () =>
			Response.json({ ...valid, patch: "diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n" }),
		),
	);
	await user.click(button("Issue"));
	await jump(user, jumpBefore);
	await screen.findByText(/could not be rendered/i);
	await dismiss();
	network.use(fileHandler(analysis));
	await user.click(button("Reload file"));
	expect(await screen.findByRole("textbox", { name: renamed })).toHaveValue("before");
	expect(editor(renamed)).not.toHaveFocus();
	expect(report).toHaveBeenCalledExactlyOnceWith("Unexpected Forge failure", expect.any(Error));
});

it("uses active text and cached pins to flag stale citations without fetching files on review or copy", async () => {
	const network = serve();
	const user = userEvent.setup();
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	const comparison = { kind: "gitlab-mr", repository: ".", iid: 42 } as const;
	let pin: GitLabMrIdentity = { ...comparison, versionId: 7, base: "fixture-baseline", head: "head-7" };
	seed({ ...afterNote, id: "mr", comparison, pin, text: "historical" }, beforeNote, deletedNote);
	const file = fileObservation(source, analysis);
	if (file.kind !== "text") throw new Error("Expected a text observation");
	const historical = (request: Request) => new URL(request.url).searchParams.get("comparison") === "gitlab-mr";
	const reads: string[] = [];
	let changed = false;
	const binary = { ...source, statistics: { added: 0, removed: 0, binary: true } };
	network.use(
		http.get(analysisUrl, ({ request }) =>
			Response.json(
				historical(request)
					? { ...analysis, comparison: pin }
					: { ...analysis, nodes: { ...analysis.nodes, "app.ts": binary } },
			),
		),
		fileContentHandler(analysis, { "gone.md": "# Revised guide\n" }),
		http.get(fileUrl, ({ request }) => {
			if (new URL(request.url).searchParams.get("path") !== "app.ts") return;
			return Response.json(
				historical(request)
					? { ...file, comparison: pin }
					: { ...file, patch: changed ? file.patch.replace("-old app.ts 0", "-updated") : file.patch },
			);
		}),
	);
	network.use(
		http.get(`${fileUrl}*`, ({ request }) => {
			reads.push(request.url);
		}),
	);
	open("?comparison=gitlab-mr&repo=.&mr=42&path=app.ts");
	await screen.findByRole("button", { name: /Draft.*historical/ });
	pin = { ...pin, versionId: 8, head: "head-8" };
	await user.click(refresh());
	await screen.findByText(/Historical observation of saved diff 8/);
	await user.click(button("Issue"));
	expect(reads.length).toBeGreaterThan(0);
	const checkStale = async (count: number) => {
		const prior = reads.length;
		await user.click(trigger());
		expect(review().getAllByText(stale)).toHaveLength(count);
		await user.click(copyReview());
		await review().findByText(/review copied/i);
		expect(reads).toHaveLength(prior);
	};
	await checkStale(1);
	expect(copy).toHaveBeenCalledWith(expect.stringContaining("saved diff 7"));
	await user.click(review().getByRole("button", { name: jumpCurrent }));
	expect(await screen.findByText(jumpError)).toBeVisible();
	await user.click(button(/Dismiss.*jump/i));
	await user.click(button("Changes"));
	await user.click(await screen.findByRole("button", { name: "Select app.ts", pressed: false }));
	await screen.findByRole("textbox", { name: renamed });
	// The newer active text overrides the binary discovery, but cannot clear the historical mismatch.
	await checkStale(1);
	await user.keyboard("{Escape}");
	changed = true;
	await user.click(refresh());
	await waitFor(() => expect(screen.getByLabelText("Rendered diff text")).toHaveTextContent("updated"));
	await checkStale(2);
	expect(review().getByText("old app.ts 0")).toBeVisible();
	await user.click(review().getByRole("button", { name: jumpBefore }));
	expect(await screen.findByText(jumpError)).toBeVisible();
	await user.click(button("Select gone.md"));
	await waitFor(() => expect(screen.getByLabelText("Rendered diff text")).toHaveTextContent("old gone.md"));
	await user.click(button("View"));
	await screen.findByRole("heading", { name: "Revised guide" });
	await checkStale(3);
	expect(copy).toHaveBeenLastCalledWith(expect.stringContaining("> # Previous guide\nrestore"));
});
