import { type ComparisonSelection, parseAddress } from "../../../Internal/comparisonSelection";
import { matchesReviewAnchor, type ReviewComment } from "./reviewAnchor";

type Draft = { comments: readonly ReviewComment[]; overallMessage: string };
type Warning = { kind: "unbound" | "unavailable" | "checkout-mismatch"; occurrence: number };
type Snapshot = Draft & { suspended: boolean; warning: Warning | undefined };
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const empty: Draft = { comments: [], overallMessage: "" };

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function nonblank(value: unknown): value is string {
	return typeof value === "string" && !!value.trim();
}

function positiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validReference(comparison: unknown, path: unknown): comparison is ComparisonSelection {
	if (!record(comparison) || typeof path !== "string" || !path || path === ".") return false;
	// Use the address parser's comparison-specific rules for literal Git paths and requested revisions.
	const { kind, planPath, repository, iid, mode, commit, base, head } = comparison;
	const fields = { comparison: kind, path };
	switch (kind) {
		case "working-changes":
			return !!parseAddress(fields);
		case "chunk-plan":
			return !!parseAddress({ ...fields, planPath });
		case "gitlab-mr":
			return positiveInteger(iid) && !!parseAddress({ ...fields, repo: repository, mr: String(iid) });
		case "git-commits":
			return !!parseAddress({
				...fields,
				repo: repository,
				mode,
				...(mode === "single" ? { commit } : { base, head }),
			});
		default:
			return false;
	}
}

function validPin(comparison: ComparisonSelection, pin: unknown) {
	if (comparison.kind === "working-changes" || comparison.kind === "chunk-plan") return pin === undefined;
	if (!record(pin) || pin.kind !== comparison.kind || pin.repository !== comparison.repository || !nonblank(pin.head))
		return false;
	if (comparison.kind === "gitlab-mr")
		return pin.iid === comparison.iid && positiveInteger(pin.versionId) && nonblank(pin.base);
	// A single root commit has no parent tree.
	return nonblank(pin.base) || (comparison.mode === "single" && pin.base === null);
}

function validComment(value: unknown): value is ReviewComment {
	if (!record(value)) return false;
	const { comparison, pin, path, basePath, side, line, quote, mode, id, text, editing } = value;
	return (
		nonblank(id) &&
		nonblank(text) &&
		(editing === undefined || typeof editing === "boolean") &&
		(side === "base" || side === "current") &&
		positiveInteger(line) &&
		typeof quote === "string" &&
		(mode === "unified" || mode === "split" || mode === "view") &&
		validReference(comparison, path) &&
		validPin(comparison, pin) &&
		(basePath === undefined || (side === "base" && basePath !== path && validReference(comparison, basePath)))
	);
}

function decode(raw: string | null): Draft {
	if (!raw) return empty;
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		return empty;
	}
	if (!record(data) || data.version !== 1 || !Array.isArray(data.comments)) return empty;
	const comments: ReviewComment[] = [];
	for (const item of data.comments) {
		if (validComment(item) && !comments.some((prior) => prior.id === item.id || matchesReviewAnchor(prior, item)))
			comments.push(item);
	}
	return { comments, overallMessage: typeof data.overallMessage === "string" ? data.overallMessage : "" };
}

function put(comments: readonly ReviewComment[], comment: ReviewComment) {
	const next = [...comments];
	const index = next.findIndex((prior) => matchesReviewAnchor(prior, comment));
	// A previously unseen draft may already use the editor's ID for a different (possibly stale) line.
	const collision = next.findIndex((prior) => prior.id === comment.id);
	const prior = next[collision];
	if (prior && collision !== index) next[collision] = { ...prior, id: crypto.randomUUID() };
	next[index === -1 ? next.length : index] = comment;
	return next;
}

export function createReviewDraftStore(storage?: DraftStorage) {
	const listeners = new Set<() => void>();
	let key: string | undefined;
	let draft = empty;
	let hydrated = false;
	let reads = 0;
	let occurrence = 0;
	let snapshot: Snapshot = { ...empty, suspended: false, warning: undefined };

	function publish(kind?: Warning["kind"]) {
		const suspended = kind === "checkout-mismatch";
		const warning = kind && (snapshot.warning?.kind === kind ? snapshot.warning : { kind, occurrence: ++occurrence });
		snapshot = { ...(suspended ? empty : draft), suspended, warning };
		for (const listener of listeners) listener();
	}

	function hydrate(name: string) {
		// Retry one unread key before the first write. Once hydrated, even a failed write leaves
		// memory authoritative: rereading could restore deleted notes or discard newer text.
		if (reads === 2) return false;
		reads++;
		let raw: string | null;
		try {
			raw = (storage ?? globalThis.localStorage).getItem(name);
		} catch {
			return false;
		}
		const saved = decode(raw);
		draft = {
			comments: draft.comments.reduce<readonly ReviewComment[]>(put, saved.comments),
			// Clearing temporary text cannot delete an instruction the editor has not seen yet.
			overallMessage: draft.overallMessage.trim() ? draft.overallMessage : saved.overallMessage,
		};
		hydrated = true;
		return true;
	}

	function hasContent() {
		return draft.comments.length > 0 || !!draft.overallMessage.trim();
	}

	function save() {
		if (!key) return publish(hasContent() ? "unbound" : undefined);
		if (!hydrated && !hydrate(key)) return publish("unavailable");
		try {
			const target = storage ?? globalThis.localStorage;
			if (!hasContent()) target.removeItem(key);
			else target.setItem(key, JSON.stringify({ version: 1, ...draft }));
		} catch {
			return publish("unavailable");
		}
		publish();
	}

	function bind(root: string) {
		if (!root || snapshot.suspended) return;
		const name = `forge-workspace-review-draft:v1:${root}`;
		if (key === name) return;
		if (key) return publish("checkout-mismatch");
		key = name;
		const pending = hasContent();
		hydrate(name);
		if (pending) save();
		else publish(hydrated ? undefined : "unavailable");
	}

	function remove(id: string) {
		if (snapshot.suspended) return;
		const comments = draft.comments.filter((item) => item.id !== id);
		if (comments.length === draft.comments.length) return;
		draft = { ...draft, comments };
		save();
	}

	function upsert(comment: ReviewComment) {
		if (snapshot.suspended) return;
		if (!comment.text.trim()) return remove(comment.id);
		if (!validComment(comment)) return;
		draft = { ...draft, comments: put(draft.comments, comment) };
		save();
	}

	function setOverallMessage(text: string) {
		if (snapshot.suspended) return;
		draft = { ...draft, overallMessage: text };
		save();
	}

	return {
		bind,
		setOverallMessage,
		upsert,
		remove,
		getSnapshot: () => snapshot,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
