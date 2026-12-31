import type { GitLabMrReviewInput, GitLabMrReviewResult, WorkspaceAgentSendResult } from "@forge/api-contract";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { expect, it, vi } from "vitest";
import {
	createReviewDraftStore,
	createWorkspaceReviewDrafts,
	formatReviewMessage,
	matchesReviewAnchor,
	type ReviewComment,
	reviewCitedPath,
	reviewLocationLabel,
} from "../ReviewDraftData";

const suite = createTestSuiteLifecycle();
const key = "forge-workspace-review-draft:v1:/a";
const recipient = { coreId: "core", address: "t3" };
const other = { coreId: "another", address: "t3" };
const pendingSend = { ...recipient, tabName: "Review" };
const accepted = { status: "accepted", ...recipient, tabName: "Renamed" } as const;
const rejected = { status: "rejected", reason: "blocked", diagnostic: "Needs input." } as const;
const uncertain = {
	status: "uncertain",
	diagnostic: "Delivery is uncertain. Check the terminal before resending.",
} as const;
const interruption = `Review (t3): ${uncertain.diagnostic}`;
const currentRoot = async () => "/a";
const note: ReviewComment = {
	id: "note",
	comparison: { kind: "working-changes" },
	path: "app/file.ts",
	side: "current",
	line: 3,
	quote: "return 1;",
	mode: "unified",
	text: "Check the default",
};
const mr = { kind: "gitlab-mr", repository: ".", iid: 42 } as const;
const pin = { ...mr, versionId: 7, base: "parent", head: "saved" };
const historical = { ...note, id: "mr", comparison: mr, pin };
const commit = { kind: "git-commits", repository: "app", mode: "single", commit: "HEAD" } as const;
const rootCommit = {
	...note,
	id: "commit",
	comparison: commit,
	pin: { kind: commit.kind, repository: "app", base: null, head: "first" },
};

function storageWith(
	comments: unknown[] = [],
	overallMessage?: string,
	fields: { recipient?: unknown; pendingSend?: unknown } = {},
) {
	const records = new Map([[key, JSON.stringify({ version: 1, comments, overallMessage, ...fields })]]);
	return {
		records,
		saved: () => JSON.parse(records.get(key) ?? "null"),
		getItem: vi.fn((name: string) => records.get(name) ?? null),
		setItem: vi.fn((name: string, value: string) => records.set(name, value)),
		removeItem: vi.fn((name: string) => records.delete(name)),
	};
}

it("merges edits made before identity without accessing storage, keeping the newer edit across modes", () => {
	const storage = storageWith([note, historical], "Also check tests");
	const store = createReviewDraftStore(storage);
	const edit = { ...note, mode: "view", id: "new", text: "  unfinished\n", editing: true } as const;
	store.upsert(edit);
	expect(store.getSnapshot()).toMatchObject({ comments: [edit], warning: { kind: "unbound" } });
	store.remove(edit.id);
	expect(store.getSnapshot().warning).toBeUndefined();
	store.upsert(edit);
	expect(storage.getItem).not.toHaveBeenCalled();
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();
	store.bind("/a");
	store.bind("/a");
	expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(key);
	expect(store.getSnapshot().warning).toBeUndefined();
	expect(store.getSnapshot().comments).toEqual([edit, historical]);
	expect(JSON.parse(storage.records.get(key) ?? "null")).toEqual({
		version: 1,
		comments: [edit, historical],
		overallMessage: "Also check tests",
	});
});

it("flushes an instruction alone on bind, without erasing unseen text when early edits are cleared", () => {
	const storage = storageWith([], "Saved");
	const store = createReviewDraftStore(storage);
	store.setOverallMessage("Early");
	expect(store.getSnapshot().warning?.kind).toBe("unbound");
	store.setOverallMessage(" \n");
	expect(store.getSnapshot().warning).toBeUndefined();
	store.bind("/a");
	expect(store.getSnapshot().overallMessage).toBe("Saved");
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();

	const pending = createReviewDraftStore(storage);
	pending.setOverallMessage(" Newer ");
	pending.bind("/a");
	expect(pending.getSnapshot().warning).toBeUndefined();
	expect(JSON.parse(storage.records.get(key) ?? "null")).toMatchObject({ comments: [], overallMessage: " Newer " });
	pending.setOverallMessage("");
	expect(storage.records.has(key)).toBe(false);
});

it("merges or protects unread storage when the first write is an overall instruction", () => {
	const storage = storageWith([note], "Saved");
	storage.getItem.mockImplementationOnce(blocked);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	store.setOverallMessage("Newer");
	expect(JSON.parse(storage.records.get(key) ?? "null")).toMatchObject({ comments: [note], overallMessage: "Newer" });

	const unread = storageWith([note], "Saved");
	unread.getItem.mockImplementation(blocked);
	const isolated = createReviewDraftStore(unread);
	isolated.bind("/a");
	isolated.setOverallMessage("Temporary");
	isolated.setOverallMessage("");
	expect(isolated.getSnapshot().warning?.kind).toBe("unavailable");
	expect(unread.setItem).not.toHaveBeenCalled();
	expect(unread.removeItem).not.toHaveBeenCalled();
});

it("removes a cleared note immediately, but keeps a nonblank overall instruction", () => {
	for (const message of [undefined, "  ", "  Check tests  "]) {
		const storage = storageWith([note], message);
		const store = createReviewDraftStore(storage);
		store.bind("/a");
		expect(store.getSnapshot().overallMessage).toBe(message ?? "");
		store.upsert({ ...note, text: " \n\t" });
		expect(store.getSnapshot().comments).toEqual([]);
		if (message?.trim())
			expect(JSON.parse(storage.records.get(key) ?? "null")).toMatchObject({ comments: [], overallMessage: message });
		else expect(storage.records.has(key)).toBe(false);
	}
});

it("recovers from corrupt JSON and filters malformed or duplicate notes independently of valid siblings", () => {
	const invalid = [
		{ id: "" },
		{ path: "" },
		{ path: "../app/file.ts" },
		{ side: "other" },
		{ basePath: "before.ts" },
		{ side: "base", basePath: note.path },
		{ line: 0 },
		{ line: 2.5 },
		{ quote: null },
		{ mode: "markdown" },
		{ text: "   " },
		{ editing: 1 },
		{ comparison: { kind: "chunk-plan", planPath: "spec.md" } },
		{ comparison: mr },
		{ comparison: mr, pin: { ...pin, iid: 8 } },
		{ comparison: mr, pin: { ...pin, repository: "different" } },
		{ comparison: mr, pin: { ...pin, kind: "git-commits" } },
		{ comparison: mr, pin: { ...pin, versionId: 0 } },
		{ comparison: commit },
		{ comparison: commit, pin: { ...rootCommit.pin, head: "" } },
		{ comparison: { ...commit, commit: "-bad" }, pin: rootCommit.pin },
	].map((fields, i) => ({ ...note, id: `bad-${i}`, line: i + 10, ...fields }));
	const blankLine = { ...note, quote: "" };
	const storage = storageWith([
		null,
		...invalid,
		blankLine,
		historical,
		rootCommit,
		{ ...note, line: 5 },
		{ ...historical, id: "duplicate" },
	]);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	expect(store.getSnapshot().comments).toEqual([blankLine, historical, rootCommit]);
	storage.records.set(key, "{");
	const recovered = createReviewDraftStore(storage);
	recovered.bind("/a");
	expect(recovered.getSnapshot()).toMatchObject({ comments: [], overallMessage: "", warning: undefined });
	recovered.upsert(note);
	expect(JSON.parse(storage.records.get(key) ?? "null")).toEqual({ version: 1, comments: [note], overallMessage: "" });
});

it("round-trips literal whitespace filenames on both sides of a rename", () => {
	const storage = storageWith();
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	const renamed = { ...note, side: "base", path: "  ", basePath: " " } as const;
	store.upsert(renamed);
	const restored = createReviewDraftStore(storage);
	restored.bind("/a");
	expect(restored.getSnapshot().comments).toEqual([renamed]);
});

const mrKey = `forge-mr-review-draft:v1:${JSON.stringify(["/a", ".", 42])}`;
const position = { oldPath: "app/old.ts", oldLine: 2, newLine: 3 };

it("hydrates lazily by repository and iid and rejects foreign comments before deduplication or blank removal", () => {
	const storage = storageWith([note]);
	const drafts = createWorkspaceReviewDrafts(storage);
	drafts.bind("/a");
	const repo = { ...mr, repository: "app" };
	const foreign = { ...historical, comparison: repo, pin: { ...pin, repository: "app" } };
	const newer = { ...historical, comparison: { ...mr, iid: 43 }, pin: { ...pin, iid: 43 } };
	storage.records.set(
		mrKey,
		JSON.stringify({ version: 1, comments: [note, foreign, newer, historical], overallMessage: "Saved", recipient }),
	);
	const store = drafts.mr(mr);
	expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(key);
	expect(store.getSnapshot().bound).toBe(false);
	drafts.bind("/a");
	expect(store.getSnapshot()).toMatchObject({ comments: [historical], overallMessage: "Saved", bound: true });
	for (const comment of [note, foreign, newer]) {
		store.upsert(comment);
		store.upsert({ ...comment, id: historical.id, text: "" });
	}
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(store.getSnapshot().comments).toEqual([historical]);
	store.upsert({ ...historical, text: " " });
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toEqual({
		version: 1,
		comments: [],
		overallMessage: "Saved",
	});
	drafts.mr(repo).upsert(foreign);
	drafts.mr(newer.comparison).upsert(newer);
	drafts.bind("/a");
	expect(drafts.mr(mr)).toBe(store);
	expect(drafts.local.getSnapshot().comments).toEqual([note]);
	const restored = createWorkspaceReviewDrafts(storage);
	const nested = restored.mr(repo);
	const sibling = restored.mr(newer.comparison);
	restored.bind("/a");
	expect(nested.getSnapshot().comments).toEqual([foreign]);
	expect(sibling.getSnapshot().comments).toEqual([newer]);
});

it.each(["early", "retry"])("preserves paired lines on %s View edits only for the exact saved anchor", (timing) => {
	const storage = storageWith();
	const saved = { ...historical, position };
	const stale = { ...saved, id: "edit", quote: "old", position: { oldLine: 9, newLine: 3 } };
	storage.records.set(mrKey, JSON.stringify({ version: 1, comments: [stale, saved] }));
	const drafts = createWorkspaceReviewDrafts(storage);
	const store = drafts.mr(mr);
	if (timing === "retry") {
		storage.getItem.mockReturnValueOnce(null).mockImplementationOnce(blocked);
		drafts.bind("/a");
		expect(store.getSnapshot().warning?.kind).toBe("unavailable");
	}
	const edit = { ...historical, id: "edit", mode: "view" as const, position: { oldPath: position.oldPath } };
	store.upsert(edit);
	drafts.bind("/a");
	expect(store.getSnapshot().comments).toEqual([
		{ ...stale, id: expect.not.stringMatching(/^edit$/) },
		{ ...edit, position },
	]);
	store.upsert({ ...edit, quote: "replacement", position: undefined });
	expect(store.getSnapshot().comments.at(-1)?.position).toBeUndefined();
});

it("rejects malformed or inconsistent MR coordinates and positions on local comments", () => {
	const invalid = [
		{},
		{ oldPath: historical.path },
		{ oldPath: "../old" },
		{ oldLine: 2 },
		{ newLine: 4 },
		{ newLine: 3, oldLine: 0 },
		{ oldLine: 2.5, newLine: 3 },
	];
	const before = { ...historical, side: "base", basePath: "old.ts", position: { oldPath: "old.ts", oldLine: 3 } };
	const storage = storageWith([
		...invalid.map((position) => ({ ...historical, position })),
		{ ...note, position },
		{ ...before, position: { oldPath: "wrong.ts" } },
		{ ...before, position: { newLine: 3 } },
		before,
	]);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	expect(store.getSnapshot().comments).toEqual([before]);
});

const approved = { status: "submitted", actionStatus: "applied", publishedInlineCount: 0, fallbackCount: 0 } as const;
const stale = { status: "rejected", reason: "stale_version", diagnostic: "Refresh the MR." } as const;

function deferredMrSend() {
	return suite.defer<GitLabMrReviewResult>({
		label: "submit MR review",
		unfinished: { type: "resolve", value: stale },
	});
}

it("locks only the target MR before verification and posts displayed groups with their own saved versions", async () => {
	const storage = storageWith();
	const response = deferredMrSend();
	const sendMr = vi
		.fn<(input: GitLabMrReviewInput) => Promise<GitLabMrReviewResult>>()
		.mockReturnValueOnce(response.promise)
		.mockResolvedValueOnce({
			...approved,
			actionStatus: "failed",
			publishedInlineCount: 2,
			fallbackCount: 1,
			diagnostic: "MR closed.",
		});
	const verify = vi.fn(currentRoot);
	const drafts = createWorkspaceReviewDrafts(storage, undefined, verify, sendMr);
	const store = drafts.mr(mr);
	await store.submit(7, "approve");
	drafts.bind("/a");
	await store.submit(7, "comment");
	await store.submit(0, "draft");
	expect(verify).not.toHaveBeenCalled();
	const before = { ...historical, id: "before", side: "base", basePath: "app/old.ts", mode: "view" } as const;
	const older = { ...historical, id: "older", pin: { ...pin, versionId: 6 }, text: "Earlier" };
	const current = { ...historical, position, editing: true };
	store.upsert(before);
	store.upsert(older);
	store.upsert(current);
	store.setOverallMessage(" \n");
	storage.setItem.mockClear();
	const sending = store.submit(8, "approve", [current.id, older.id, before.id]);
	const locked = store.getSnapshot();
	expect(locked).toMatchObject({ sending: true, submission: { status: "sending" } });
	store.remove(before.id);
	store.upsert({ ...current, text: "Changed" });
	store.setOverallMessage("Changed");
	store.dismissSubmission();
	store.bind("/a");
	const duplicate = store.submit(8, "draft");
	expect(store.getSnapshot()).toBe(locked);
	expect(verify).toHaveBeenCalledTimes(1);
	await vi.waitFor(() => expect(sendMr).toHaveBeenCalledTimes(1));
	expect(storage.setItem).toHaveBeenCalledBefore(sendMr);
	const wire = { path: note.path, line: note.line, quote: note.quote, text: note.text, versionId: 7 };
	expect(sendMr.mock.calls[0]?.[0]).toStrictEqual({
		repository: ".",
		iid: 42,
		versionId: 8,
		action: "approve",
		comments: [
			{ ...wire, side: "current", ...position },
			{ ...wire, side: "base", oldPath: before.basePath },
			{ ...wire, side: "current", versionId: 6, text: "Earlier" },
		],
	});
	drafts.local.upsert(note);
	response.resolve(stale);
	await Promise.all([sending, duplicate]);
	expect(store.getSnapshot()).toMatchObject({
		sending: false,
		submission: { status: "rejected", message: expect.stringContaining(stale.diagnostic) },
	});
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toEqual({
		version: 1,
		comments: [before, older, current],
		overallMessage: " \n",
	});
	store.setOverallMessage("Please check");
	await store.submit(8, "approve");
	expect(sendMr.mock.calls[1]?.[0].overallComment).toBe("Please check");
	expect(store.getSnapshot()).toMatchObject({
		comments: [],
		overallMessage: "",
		submission: { status: "submitted", actionStatus: "failed", fallbackCount: 1 },
	});
	expect(store.getSnapshot().submission.message).toMatch(
		/Review submitted.*1 comment.*general note.*Approval failed.*MR closed/,
	);
	expect(storage.records.has(mrKey)).toBe(false);
	expect(drafts.local.getSnapshot().comments).toEqual([note]);
});

it("keeps overall-only feedback on uncertainty but clears it even when the subsequent action is uncertain", async () => {
	const storage = storageWith();
	const sendMr = vi
		.fn<(input: GitLabMrReviewInput) => Promise<GitLabMrReviewResult>>()
		.mockResolvedValueOnce({ status: "uncertain", diagnostic: "Inspect pending drafts in GitLab." })
		.mockResolvedValueOnce({ ...approved, actionStatus: "uncertain" });
	const store = createWorkspaceReviewDrafts(storage, undefined, currentRoot, sendMr).mr(mr);
	store.bind("/a");
	store.setOverallMessage("Only this");
	await store.submit(7, "comment");
	expect(sendMr).toHaveBeenCalledExactlyOnceWith({
		repository: ".",
		iid: 42,
		versionId: 7,
		action: "comment",
		comments: [],
		overallComment: "Only this",
	});
	const first = store.getSnapshot().submission;
	expect(first).toMatchObject({ status: "uncertain", message: expect.stringContaining("Inspect pending drafts") });
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toMatchObject({
		overallMessage: "Only this",
		pendingSend: { action: "comment" },
	});
	await store.submit(7, "draft");
	expect(store.getSnapshot()).toMatchObject({
		overallMessage: "",
		submission: {
			status: "submitted",
			actionStatus: "uncertain",
			message: expect.stringMatching(/Make MR draft.*uncertain.*GitLab/),
		},
	});
	expect(storage.records.has(mrKey)).toBe(false);
	const second = store.getSnapshot().submission;
	store.dismissSubmission(first.occurrence);
	store.setOverallMessage("Next round");
	expect(store.getSnapshot().submission).toBe(second);
	store.dismissSubmission(second.occurrence);
	expect(store.getSnapshot().submission.status).toBe("idle");
});

it.each([{ comments: [historical] }, { overallMessage: "Saved" }, { pendingSend: { action: "approve" } }])(
	"stops an action-only submit when the unread key reveals %j",
	async (saved) => {
		const storage = storageWith();
		storage.records.set(mrKey, JSON.stringify({ version: 1, comments: [], ...saved }));
		storage.getItem.mockImplementationOnce(blocked);
		const verify = vi.fn(currentRoot);
		const sendMr = vi.fn(async () => approved);
		const store = createWorkspaceReviewDrafts(storage, undefined, verify, sendMr).mr(mr);
		store.bind("/a");
		expect(store.getSnapshot().warning?.kind).toBe("unavailable");
		await store.submit(7, "draft");
		expect(store.getSnapshot()).toMatchObject({
			warning: undefined,
			sending: false,
			...("pendingSend" in saved ? { submission: { status: "uncertain" } } : saved),
		});
		expect(verify).not.toHaveBeenCalled();
		expect(sendMr).not.toHaveBeenCalled();
		expect(storage.setItem).not.toHaveBeenCalled();
		expect(storage.removeItem).not.toHaveBeenCalled();
	},
);

it("retries an empty key and recovers an interrupted action even without notes or after pre-bind edits", async () => {
	const storage = storageWith();
	storage.getItem.mockImplementationOnce(blocked);
	const sendMr = vi.fn(async () => {
		throw new Error("Lost response");
	});
	const store = createWorkspaceReviewDrafts(storage, undefined, currentRoot, sendMr).mr(mr);
	store.bind("/a");
	await store.submit(7, "approve");
	expect(storage.getItem).toHaveBeenCalledTimes(2);
	expect(storage.setItem).toHaveBeenCalledBefore(sendMr);
	expect(sendMr).toHaveBeenCalledExactlyOnceWith({
		repository: ".",
		iid: 42,
		versionId: 7,
		action: "approve",
		comments: [],
	});
	const marker = { version: 1, comments: [], overallMessage: "", pendingSend: { action: "approve" } };
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toEqual(marker);
	expect(store.getSnapshot()).toMatchObject({
		warning: undefined,
		sending: false,
		submission: { status: "uncertain" },
	});
	const verify = vi.fn(currentRoot).mockRejectedValueOnce(new Error("Offline"));
	const restored = createWorkspaceReviewDrafts(storage, undefined, verify, sendMr).mr(mr);
	restored.bind("/a");
	expect(restored.getSnapshot().submission).toMatchObject({
		status: "uncertain",
		message: expect.stringMatching(/Approve.*GitLab/),
	});
	await restored.submit(7, "draft");
	expect(sendMr).toHaveBeenCalledTimes(1);
	expect(restored.getSnapshot().submission).toMatchObject({
		status: "uncertain",
		message: expect.stringMatching(/checkout.*Approve/),
	});
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toEqual(marker);
	restored.dismissSubmission();
	expect(storage.removeItem).toHaveBeenCalledExactlyOnceWith(mrKey);
	storage.records.set(mrKey, JSON.stringify(marker));
	const early = createWorkspaceReviewDrafts(storage).mr(mr);
	early.upsert(historical);
	early.bind("/a");
	expect(early.getSnapshot()).toMatchObject({ comments: [historical], submission: { status: "uncertain" } });
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toEqual({ ...marker, comments: [historical] });
	early.dismissSubmission();
	expect(JSON.parse(storage.records.get(mrKey) ?? "null")).toEqual({
		version: 1,
		comments: [historical],
		overallMessage: "",
	});
});

it("never writes or removes an unread MR key after two failed reads, even on successful submission", async () => {
	const storage = storageWith();
	storage.getItem.mockImplementation(blocked);
	const response = deferredMrSend();
	const sendMr = vi.fn(() => response.promise);
	const store = createWorkspaceReviewDrafts(storage, undefined, currentRoot, sendMr).mr(mr);
	store.bind("/a");
	const sending = store.submit(7, "approve");
	await vi.waitFor(() => expect(sendMr).toHaveBeenCalledTimes(1));
	expect(store.getSnapshot().warning).toMatchObject({ kind: "unavailable", unsaved: true });
	response.resolve(approved);
	await sending;
	expect(store.getSnapshot()).toMatchObject({ warning: { kind: "unavailable" }, submission: { status: "submitted" } });
	expect(storage.getItem).toHaveBeenCalledTimes(2);
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();
});

it("removes action-only markers on refusal and success and publishes independent scope snapshots", async () => {
	const storage = storageWith([note], "", { recipient });
	const sendMr = vi
		.fn<() => Promise<GitLabMrReviewResult>>()
		.mockResolvedValueOnce(stale)
		.mockResolvedValueOnce(approved);
	const drafts = createWorkspaceReviewDrafts(storage, async () => accepted, currentRoot, sendMr);
	const store = drafts.mr(mr);
	drafts.bind("/a");
	const listener = vi.fn();
	drafts.subscribe(listener);
	const emptyWarnings = drafts.getWarnings();
	await drafts.local.submit("Local", "Review");
	const local = drafts.getSubmissions();
	expect(local).toEqual([{ store: drafts.local, submission: drafts.local.getSnapshot().submission }]);
	expect(listener).toHaveBeenCalled();
	expect(drafts.getWarnings()).toBe(emptyWarnings);
	const sibling = drafts.mr({ ...mr, iid: 43 });
	sibling.setOverallMessage("Unbound");
	const warnings = drafts.getWarnings();
	expect(warnings).not.toBe(emptyWarnings);
	expect(drafts.getSubmissions()).toBe(local);
	listener.mockClear();
	await store.submit(7, "approve");
	expect(listener).toHaveBeenCalled();
	expect(drafts.getWarnings()).toBe(warnings);
	expect(drafts.getSubmissions()).toEqual([...local, { store, submission: store.getSnapshot().submission }]);
	expect(store.getSnapshot().submission.status).toBe("rejected");
	expect(storage.records.has(mrKey)).toBe(false);
	await store.submit(7, "approve");
	expect(store.getSnapshot().submission).toMatchObject({ status: "submitted", actionStatus: "applied" });
	expect(storage.removeItem.mock.calls.filter(([name]) => name === mrKey)).toHaveLength(2);
	expect(storage.records.has(mrKey)).toBe(false);
	store.dismissSubmission();
	expect(drafts.getSubmissions()).toEqual(local);
});

it("suspends every scope on an MR preflight mismatch and still publishes a sibling’s late outcome without storage", async () => {
	const storage = storageWith([note]);
	const response = deferredMrSend();
	const sendMr = vi.fn(() => response.promise);
	const verify = vi.fn(currentRoot).mockResolvedValueOnce("/a").mockResolvedValueOnce("/b");
	const drafts = createWorkspaceReviewDrafts(storage, undefined, verify, sendMr);
	const store = drafts.mr(mr);
	const sibling = drafts.mr({ ...mr, iid: 43 });
	drafts.bind("/a");
	const sending = store.submit(7, "approve");
	await vi.waitFor(() => expect(sendMr).toHaveBeenCalledTimes(1));
	storage.setItem.mockClear();
	storage.getItem.mockClear();
	await sibling.submit(7, "draft");
	const later = drafts.mr({ ...mr, iid: 44 });
	drafts.bind("/a");
	for (const scope of [store, sibling, later, drafts.local]) {
		scope.setOverallMessage("Wrong checkout");
		expect(scope.getSnapshot()).toMatchObject({ suspended: true, comments: [], overallMessage: "" });
	}
	const warnings = drafts.getWarnings();
	expect(warnings).toEqual([{ store: drafts.local, warning: expect.objectContaining({ kind: "checkout-mismatch" }) }]);
	expect(store.getSnapshot().sending).toBe(true);
	expect(sibling.getSnapshot().submission.status).toBe("rejected");
	response.resolve(approved);
	await sending;
	expect(store.getSnapshot()).toMatchObject({ suspended: true, sending: false, submission: { status: "submitted" } });
	expect(drafts.getSubmissions()).toContainEqual({ store, submission: store.getSnapshot().submission });
	store.dismissSubmission();
	await store.submit(7, "approve");
	expect(drafts.getWarnings()).toBe(warnings);
	expect(sendMr).toHaveBeenCalledTimes(1);
	expect(storage.getItem).not.toHaveBeenCalled();
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();
});

it("requires explicit removal of legacy MR comments before local submission", async () => {
	const storage = storageWith([note, historical], "", { recipient });
	const send = vi.fn(async () => accepted);
	const store = createReviewDraftStore(storage, send, currentRoot);
	store.bind("/a");
	store.upsert({ ...historical, text: "edited" });
	store.upsert({ ...historical, text: "" });
	expect(store.getSnapshot().comments).toEqual([note, historical]);
	await store.submit("mixed", "Review");
	expect(send).not.toHaveBeenCalled();
	store.remove(historical.id);
	await store.submit("local", "Review");
	expect(send).toHaveBeenCalledExactlyOnceWith({ ...recipient, text: "local" });
});

it("retains the recipient through repeated whitespace edits only until explicit removal", () => {
	const store = createReviewDraftStore(storageWith([note], "", { recipient }));
	store.bind("/a");
	store.upsert({ ...note, text: "" });
	store.upsert({ ...note, text: " " });
	store.upsert(note);
	expect(store.getSnapshot().recipient).toEqual(recipient);
	store.upsert({ ...note, text: "" });
	store.remove(note.id);
	store.upsert(note);
	expect(store.getSnapshot().recipient).toBeUndefined();
});

it("suspends existing and future MR drafts on a pre-send mismatch without any further storage access", async () => {
	const storage = storageWith([note], "", { recipient });
	const send = vi.fn(async () => accepted);
	const drafts = createWorkspaceReviewDrafts(storage, send, async () => "/b");
	const store = drafts.mr(mr);
	drafts.bind("/a");
	store.upsert(historical);
	storage.setItem.mockClear();
	await drafts.local.submit("local", "Review");
	const later = drafts.mr({ ...mr, iid: 43 });
	drafts.bind("/a");
	for (const scope of [drafts.local, store, later]) {
		scope.setOverallMessage("wrong");
		expect(scope.getSnapshot()).toMatchObject({ suspended: true, comments: [], overallMessage: "" });
	}
	expect(drafts.getWarnings()).toHaveLength(1);
	expect(send).not.toHaveBeenCalled();
	expect(storage.getItem).toHaveBeenCalledTimes(2);
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();
});

function blocked(): never {
	throw new DOMException("Storage blocked", "SecurityError");
}

it("retries an unread draft before writing and merges instead of overwriting unseen work", () => {
	const storage = storageWith([historical, note]);
	storage.getItem.mockImplementationOnce(blocked);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	expect(store.getSnapshot().warning?.kind).toBe("unavailable");
	// The editor could not know its ID was already used by the unrelated saved comment.
	const edit = { ...note, id: historical.id, text: "newer" };
	store.upsert(edit);
	expect(store.getSnapshot().warning).toBeUndefined();
	expect(JSON.parse(storage.records.get(key) ?? "null").comments).toEqual([
		{ ...historical, id: expect.not.stringMatching(/^mr$/) },
		edit,
	]);
});

it("stays in memory after a failed retry, never overwriting or deleting the unseen key", () => {
	const storage = storageWith([historical]);
	storage.getItem.mockImplementationOnce(blocked).mockImplementationOnce(blocked);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	store.upsert(note);
	expect(store.getSnapshot().comments).toEqual([note]);
	store.remove(note.id);
	expect(store.getSnapshot()).toMatchObject({ comments: [], warning: { kind: "unavailable" } });
	expect(storage.getItem).toHaveBeenCalledTimes(2);
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();
});

it("keeps memory authoritative during write failures and starts a fresh warning only after recovery", () => {
	const storage = storageWith([note]);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	storage.setItem
		.mockImplementationOnce(() => {
			throw new DOMException("Full", "QuotaExceededError");
		})
		.mockImplementationOnce(blocked);
	const changed = { ...note, text: "new" };
	store.upsert(changed);
	const first = store.getSnapshot().warning;
	expect(first?.kind).toBe("unavailable");
	store.upsert(rootCommit);
	expect(store.getSnapshot().warning).toEqual(first);
	expect(store.getSnapshot().comments).toEqual([changed, rootCommit]);
	store.remove(rootCommit.id);
	expect(store.getSnapshot().warning).toBeUndefined();
	expect(JSON.parse(storage.records.get(key) ?? "null").comments).toEqual([changed]);
	storage.removeItem.mockImplementationOnce(blocked);
	store.remove(note.id);
	expect(store.getSnapshot().comments).toEqual([]);
	expect(store.getSnapshot().warning?.kind).toBe("unavailable");
	expect(store.getSnapshot().warning?.occurrence).toBeGreaterThan(first?.occurrence ?? 0);
	store.upsert(rootCommit);
	expect(storage.getItem).toHaveBeenCalledTimes(1);
	expect(JSON.parse(storage.records.get(key) ?? "null").comments).toEqual([rootCommit]);
});

it("suspends projection and storage permanently on a checkout change, even after the original root returns", () => {
	const storage = storageWith([note], "Message");
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	expect(store.getSnapshot().comments).toEqual([note]);
	for (const root of ["/b", "/a"]) {
		store.bind(root);
		store.setOverallMessage("Wrong checkout");
		store.remove(note.id);
		store.upsert(rootCommit);
		expect(store.getSnapshot()).toMatchObject({
			suspended: true,
			comments: [],
			overallMessage: "",
			warning: { kind: "checkout-mismatch" },
		});
	}
	expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(key);
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(storage.removeItem).not.toHaveBeenCalled();
});

it("keeps a recipient for one nonempty round, including an instruction alone, but sends only comments", async () => {
	const storage = storageWith([], " \n", { recipient, pendingSend });
	const send = vi.fn(async () => accepted);
	const store = createReviewDraftStore(storage, send);
	store.bind("/a");
	store.setRecipient(recipient);
	expect(store.getSnapshot().recipient).toBeUndefined();
	expect(store.getSnapshot().submission.status).toBe("idle");
	expect(storage.setItem).not.toHaveBeenCalled();
	store.upsert(note);
	await store.submit("Review", "Review");
	store.setRecipient(recipient);
	store.setOverallMessage("Check tests");
	store.remove(note.id);
	await store.submit("Check tests", "Review");
	expect(send).not.toHaveBeenCalled();
	expect(storage.saved()).toEqual({ version: 1, comments: [], overallMessage: "Check tests", recipient });
	const restored = createReviewDraftStore(storage);
	restored.bind("/a");
	expect(restored.getSnapshot().recipient).toEqual(recipient);
	restored.setOverallMessage(" ");
	expect(restored.getSnapshot().recipient).toBeUndefined();
	expect(storage.records.has(key)).toBe(false);
	restored.upsert(note);
	restored.setRecipient(other);
	restored.upsert({ ...note, text: "" });
	expect(restored.getSnapshot().recipient).toBeUndefined();
});

it("ignores malformed optional delivery fields without dropping the saved comments", () => {
	const storage = storageWith([note], "", {
		recipient: { ...recipient, address: " " },
		pendingSend: { ...pendingSend, tabName: null },
	});
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	expect(store.getSnapshot().recipient).toBeUndefined();
	expect(store.getSnapshot()).toMatchObject({ comments: [note], submission: { status: "idle" } });
});

it("merges early edits without sending before identity or acknowledging a stored interruption", async () => {
	const storage = storageWith([note], "Saved", { recipient, pendingSend });
	const send = vi.fn(async () => accepted);
	const store = createReviewDraftStore(storage, send);
	store.upsert(rootCommit);
	store.setRecipient(recipient);
	expect(store.getSnapshot()).toMatchObject({ bound: false, recipient, submission: { status: "idle" } });
	await store.submit("Not yet", "Review");
	store.bind("/a");
	expect(send).not.toHaveBeenCalled();
	expect(store.getSnapshot()).toMatchObject({
		bound: true,
		sending: false,
		comments: [note, rootCommit],
		recipient,
		submission: { status: "uncertain", message: interruption },
	});
	expect(storage.saved()).toMatchObject({ comments: [note, rootCommit], recipient, pendingSend });
});

function deferredSend() {
	return suite.defer<WorkspaceAgentSendResult>({
		label: "submit review",
		unfinished: { type: "resolve", value: uncertain },
	});
}

it("locks the submitted draft before dispatch, sends once and clears only after acceptance", async () => {
	const storage = storageWith([note], "Instruction", { recipient });
	const response = deferredSend();
	const send = vi.fn(() => response.promise);
	const store = createReviewDraftStore(storage, send, currentRoot);
	store.bind("/a");
	const text = " Review · Проект\n\n1. Note\n";
	const submitted = store.submit(text, pendingSend.tabName);
	const locked = store.getSnapshot();
	expect(locked).toMatchObject({
		sending: true,
		submission: { status: "sending", message: "Sending review to Review…" },
	});
	store.bind("/a");
	store.setRecipient(other);
	store.remove(note.id);
	store.upsert(rootCommit);
	store.setOverallMessage("changed");
	store.dismissSubmission();
	const duplicate = store.submit("duplicate", "Other");
	expect(store.getSnapshot()).toBe(locked);
	expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(key);
	await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	expect(storage.setItem).toHaveBeenCalledBefore(send);
	expect(storage.saved()).toMatchObject({ comments: [note], overallMessage: "Instruction", recipient, pendingSend });
	expect(send).toHaveBeenCalledExactlyOnceWith({ ...recipient, text });
	response.resolve(accepted);
	await Promise.all([submitted, duplicate]);
	expect(storage.records.has(key)).toBe(false);
	expect(store.getSnapshot()).toMatchObject({
		sending: false,
		comments: [],
		overallMessage: "",
		submission: { status: "accepted", message: "Sent to Renamed." },
	});
	expect(store.getSnapshot().recipient).toBeUndefined();
	const outcome = store.getSnapshot().submission;
	expect(outcome.occurrence).toBeGreaterThan(locked.submission.occurrence);
	store.dismissSubmission(locked.submission.occurrence);
	expect(store.getSnapshot().submission).toEqual(outcome);
	store.dismissSubmission(outcome.occurrence);
	expect(store.getSnapshot().submission.status).toBe("idle");
});

it("keeps an uncertain send through editor-only changes and retargeting until explicitly dismissed", async () => {
	const storage = storageWith([note], "Saved", { recipient });
	const send = vi.fn(async () => uncertain);
	const store = createReviewDraftStore(storage, send, currentRoot);
	store.bind("/a");
	await store.submit("Review", pendingSend.tabName);
	expect(send).toHaveBeenCalledTimes(1);
	const outcome = store.getSnapshot().submission;
	expect(outcome).toMatchObject({ status: "uncertain", message: interruption });
	expect(store.getSnapshot().sending).toBe(false);
	expect(storage.saved().pendingSend).toEqual(pendingSend);
	store.upsert({ ...note, editing: true, mode: "view" });
	store.upsert({ ...note, editing: false, mode: "view" });
	store.setOverallMessage("Saved");
	store.setRecipient(other);
	store.dismissSubmission(outcome.occurrence - 1);
	expect(store.getSnapshot().submission).toEqual(outcome);
	expect(storage.saved()).toMatchObject({
		recipient: other,
		pendingSend,
		comments: [{ editing: false, mode: "view" }],
	});
	storage.setItem.mockClear();
	const restored = createReviewDraftStore(storage);
	restored.bind("/a");
	expect(storage.setItem).not.toHaveBeenCalled();
	expect(restored.getSnapshot()).toMatchObject({
		sending: false,
		recipient: other,
		submission: { status: "uncertain", message: interruption },
	});
	restored.dismissSubmission();
	expect(restored.getSnapshot().submission.status).toBe("idle");
	expect(storage.saved()).not.toHaveProperty("pendingSend");
	expect(storage.saved().recipient).toEqual(other);
});

it.each(["add", "remove", "rewrite", "instruction"])("clears an interrupted send on content change: %s", (change) => {
	const storage = storageWith([note], "Saved", { recipient, pendingSend });
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	expect(store.getSnapshot().submission.status).toBe("uncertain");
	switch (change) {
		case "add":
			store.upsert(rootCommit);
			break;
		case "remove":
			store.remove(note.id);
			break;
		case "rewrite":
			store.upsert({ ...note, text: "New text" });
			break;
		case "instruction":
			store.setOverallMessage("New instruction");
			break;
	}
	expect(store.getSnapshot().submission.status).toBe("idle");
	expect(storage.saved()).not.toHaveProperty("pendingSend");
	expect(storage.saved().recipient).toEqual(recipient);
});

it("unlocks on unexpected failure, replaces the marker on manual retry, and keeps a refused draft editable", async () => {
	const storage = storageWith([note], "Saved", { recipient });
	const refusalResponse = deferredSend();
	const send = vi
		.fn<() => Promise<WorkspaceAgentSendResult>>()
		.mockRejectedValueOnce(new Error("Disconnected"))
		.mockReturnValueOnce(refusalResponse.promise)
		.mockResolvedValueOnce(accepted);
	const store = createReviewDraftStore(storage, send, currentRoot);
	store.bind("/a");
	await store.submit("Review", pendingSend.tabName);
	expect(send).toHaveBeenCalledTimes(1);
	expect(store.getSnapshot()).toMatchObject({
		sending: false,
		submission: { status: "uncertain", message: interruption },
	});
	expect(storage.saved().pendingSend).toEqual(pendingSend);
	const retry = store.submit("Review", "Renamed");
	await vi.waitFor(() => expect(storage.saved().pendingSend).toEqual({ ...recipient, tabName: "Renamed" }));
	refusalResponse.resolve(rejected);
	await retry;
	const refusal = store.getSnapshot().submission;
	expect(refusal).toMatchObject({ status: "rejected", message: rejected.diagnostic });
	expect(store.getSnapshot()).toMatchObject({ sending: false, recipient, comments: [note], overallMessage: "Saved" });
	expect(storage.saved()).toEqual({ version: 1, comments: [note], overallMessage: "Saved", recipient });
	store.setRecipient(other);
	expect(store.getSnapshot().submission.status).toBe("idle");
	store.setRecipient(recipient);
	store.setOverallMessage("Newer");
	expect(store.getSnapshot().overallMessage).toBe("Newer");
	await store.submit("Updated review", "Renamed");
	store.dismissSubmission(refusal.occurrence);
	expect(store.getSnapshot().submission.status).toBe("accepted");
	expect(send).toHaveBeenCalledTimes(3);
});

it("continues in memory when the marker cannot be written", async () => {
	const storage = storageWith([note], "", { recipient });
	storage.setItem.mockImplementationOnce(blocked);
	const response = deferredSend();
	const store = createReviewDraftStore(storage, () => response.promise, currentRoot);
	store.bind("/a");
	const submitted = store.submit("Review", pendingSend.tabName);
	await vi.waitFor(() =>
		expect(store.getSnapshot()).toMatchObject({ sending: true, warning: { kind: "unavailable" } }),
	);
	response.resolve(uncertain);
	await submitted;
	expect(store.getSnapshot()).toMatchObject({
		sending: false,
		warning: undefined,
		submission: { status: "uncertain" },
	});
	expect(storage.saved().pendingSend).toEqual(pendingSend);
});

it.each([accepted, uncertain])(
	"never resumes storage when $status arrives after a checkout mismatch",
	async (result) => {
		const storage = storageWith([note], "Saved", { recipient });
		const response = deferredSend();
		const send = vi.fn(() => response.promise);
		const store = createReviewDraftStore(storage, send, currentRoot);
		store.bind("/a");
		const submitted = store.submit("Review", pendingSend.tabName);
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		storage.setItem.mockClear();
		store.bind("/b");
		const warning = store.getSnapshot().warning;
		expect(warning?.kind).toBe("checkout-mismatch");
		expect(store.getSnapshot()).toMatchObject({
			suspended: true,
			sending: true,
			comments: [],
			submission: { status: "sending" },
		});
		response.resolve(result);
		await submitted;
		expect(store.getSnapshot()).toMatchObject({
			suspended: true,
			sending: false,
			comments: [],
			warning,
			submission: { status: result.status },
		});
		store.dismissSubmission();
		store.bind("/a");
		await store.submit("Retry", "Review");
		expect(store.getSnapshot()).toMatchObject({ suspended: true, warning, submission: { status: "idle" } });
		expect(send).toHaveBeenCalledTimes(1);
		expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(key);
		expect(storage.setItem).not.toHaveBeenCalled();
		expect(storage.removeItem).not.toHaveBeenCalled();
	},
);

it("exports numbered first-seen groups by file and revision with unambiguous Before citations", () => {
	const draft = { workspaceName: "Sample", overallMessage: "  Check tests  " };
	expect(formatReviewMessage({ ...draft, comments: [] })).toBeNull();
	expect(formatReviewMessage({ ...draft, comments: [], allowOverallOnly: true })).toBe(
		"Review · Sample\n\nCheck tests",
	);
	const comments: ReviewComment[] = [
		{ ...historical, text: "  First\npoint  " },
		{ ...historical, id: "updated", pin: { ...pin, mergeResult: true, head: "merged" }, text: "Merge preview" },
		{ ...historical, id: "another", path: "other.ts", side: "base", quote: "", text: "Blank" },
		{ ...historical, id: "before", side: "base", basePath: "old.ts", quote: "old\rline", text: "Original" },
		{ ...note, id: "plan", comparison: { kind: "chunk-plan", planPath: "a/ChunkPlan.md" } },
	];
	expect(formatReviewMessage({ ...draft, comments })).toBe(
		[
			"Review · Sample",
			"Check tests",
			"1. app/file.ts:3 (MR . !42 · saved diff 7)\n> return 1;\nFirst\npoint",
			"2. old.ts (Before L3, renamed to app/file.ts · MR . !42 · saved diff 7)\n> old line\nOriginal",
			"3. app/file.ts:3 (MR . !42 · merge result parent..merged)\n> return 1;\nMerge preview",
			"4. other.ts (Before L3 · MR . !42 · saved diff 7)\n>\nBlank",
			"5. app/file.ts:3 (Synthetic ChunkPlan · a/ChunkPlan.md)\n> return 1;\nCheck the default",
		].join("\n\n"),
	);
});

it("keeps literal line breaks and backslash escapes distinct on single citation lines", () => {
	const comparison = { kind: "chunk-plan", planPath: "a\tplan" } as const;
	const path = "one\nother.ts";
	const basePath = "one\\nother.ts";
	const message = formatReviewMessage({
		workspaceName: "a\nb",
		overallMessage: "",
		comments: [
			{ ...note, comparison, path },
			{ ...note, comparison, path, side: "base", basePath },
		],
	});
	expect(message?.split("\n").filter((line) => line && !line.startsWith(">") && line !== note.text)).toEqual([
		'Review · "a\\nb"',
		'1. "one\\nother.ts":3 (Synthetic ChunkPlan · "a\\tplan")',
		'2. "one\\\\nother.ts" (Before L3, renamed to "one\\nother.ts" · Synthetic ChunkPlan · "a\\tplan")',
	]);
});

it("names requested commit refs and observed SHAs even without an instruction or workspace name", () => {
	const comments: ReviewComment[] = [
		note,
		{ ...rootCommit, pin: { ...rootCommit.pin, head: "1234567890" } },
		{
			...note,
			id: "range",
			comparison: { kind: "git-commits", repository: "app", mode: "range", base: "main", head: "HEAD" },
			pin: { ...rootCommit.pin, base: "abcdef1234", head: "1234567890" },
		},
	];
	const message = formatReviewMessage({ workspaceName: "", overallMessage: " ", comments });
	expect(message).toMatch(/^Review\n\n1\. app\/file.ts:3 \(Working Changes\)/);
	expect(message).toContain("(Commits · app · HEAD · 12345678)");
	expect(message).toContain("(Commits · app · main → HEAD · abcdef12..12345678)");
});

it("requires both the exact requested comparison and the observed revision and quote", () => {
	expect(matchesReviewAnchor(historical, { ...historical, mode: "view" })).toBe(true);
	expect(matchesReviewAnchor(historical, { ...historical, path: "other.ts" })).toBe(false);
	expect(matchesReviewAnchor(historical, { ...historical, line: 4 })).toBe(false);
	expect(matchesReviewAnchor(historical, { ...historical, pin: undefined })).toBe(false);
	expect(matchesReviewAnchor(historical, { ...historical, pin: { ...pin, versionId: 8 } })).toBe(false);
	expect(matchesReviewAnchor(historical, { ...historical, quote: "different" })).toBe(false);
	expect(matchesReviewAnchor(rootCommit, { ...rootCommit, pin: { ...rootCommit.pin, head: "second" } })).toBe(false);
	expect(matchesReviewAnchor(rootCommit, { ...rootCommit, comparison: { ...commit, commit: "main" } })).toBe(false);
});

it("retains stale quotes, opposite sides, rename sources and synthetic plans independently", () => {
	const storage = storageWith([note]);
	const store = createReviewDraftStore(storage);
	store.bind("/a");
	const before = { ...note, id: "before", side: "base", mode: "split" } as const;
	const rename = { ...before, id: "rename", basePath: "app/old.ts" };
	const plan = { ...note, id: "plan", comparison: { kind: "chunk-plan", planPath: "a/ChunkPlan.md" } } as const;
	const staleReplacement = { ...note, id: "new", quote: "return 2;" };
	const comments = [note, before, rename, plan, staleReplacement];
	for (const comment of comments) store.upsert(comment);
	const reloaded = createReviewDraftStore(storage);
	reloaded.bind("/a");
	expect(reloaded.getSnapshot().comments).toEqual(comments);
	expect(matchesReviewAnchor(plan, { ...plan, comparison: { ...plan.comparison, planPath: "b/ChunkPlan.md" } })).toBe(
		false,
	);
	expect(reviewCitedPath(rename)).toBe("app/old.ts");
	expect(reviewCitedPath(note)).toBe(note.path);
	expect(reviewLocationLabel(rename)).toBe("Before L3");
	expect(reviewLocationLabel(note)).toBe("L3");
});
