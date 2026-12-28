import { expect, it, vi } from "vitest";
import {
	createReviewDraftStore,
	formatReviewMessage,
	matchesReviewAnchor,
	type ReviewComment,
	reviewCitedPath,
	reviewLocationLabel,
} from "../ReviewDraftData";

const key = "forge-workspace-review-draft:v1:/a";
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

function storageWith(comments: unknown[] = [], overallMessage?: string) {
	const records = new Map([[key, JSON.stringify({ version: 1, comments, overallMessage })]]);
	return {
		records,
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
	const renamed = { ...historical, side: "base", path: "  ", basePath: " " } as const;
	store.upsert(renamed);
	const restored = createReviewDraftStore(storage);
	restored.bind("/a");
	expect(restored.getSnapshot().comments).toEqual([renamed]);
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
	store.upsert(historical);
	expect(store.getSnapshot().warning).toEqual(first);
	expect(store.getSnapshot().comments).toEqual([changed, historical]);
	store.remove(historical.id);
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
		store.upsert(historical);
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

it("exports numbered first-seen groups by file and revision with unambiguous Before citations", () => {
	const draft = { workspaceName: "Sample", overallMessage: "  Check tests  " };
	expect(formatReviewMessage({ ...draft, comments: [] })).toBeNull();
	const comments: ReviewComment[] = [
		{ ...historical, text: "  First\npoint  " },
		{ ...historical, id: "updated", pin: { ...pin, versionId: 8 }, text: "Second version" },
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
			"3. app/file.ts:3 (MR . !42 · saved diff 8)\n> return 1;\nSecond version",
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
