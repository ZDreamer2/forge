import { type ComparisonSelection, parseAddress } from "../../../Internal/comparisonSelection";
import { matchesReviewAnchor, mergeReviewPosition, type ReviewComment } from "./reviewAnchor";

export type Draft = { comments: readonly ReviewComment[]; overallMessage: string };
export type Warning = { kind: "unbound" | "unavailable" | "checkout-mismatch"; occurrence: number; unsaved: boolean };
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function hasContent(draft: Draft) {
	return draft.comments.length > 0 || !!draft.overallMessage.trim();
}

export function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

export function nonblank(value: unknown): value is string {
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
		return (
			pin.iid === comparison.iid &&
			positiveInteger(pin.versionId) &&
			nonblank(pin.base) &&
			(pin.mergeResult === undefined || pin.mergeResult === true)
		);
	// A single root commit has no parent tree.
	return nonblank(pin.base) || (comparison.mode === "single" && pin.base === null);
}

function validPosition(value: unknown, comparison: ComparisonSelection, anchor: Record<string, unknown>) {
	if (value === undefined) return true;
	if (comparison.kind !== "gitlab-mr" || !record(value)) return false;
	const { oldPath, oldLine, newLine } = value;
	if (
		oldPath !== undefined &&
		(oldPath === anchor.path ||
			!validReference(comparison, oldPath) ||
			(anchor.side === "base" && oldPath !== anchor.basePath))
	)
		return false;
	if (oldLine === undefined && newLine === undefined) return oldPath !== undefined;
	return (
		(oldLine === undefined || positiveInteger(oldLine)) &&
		(newLine === undefined || positiveInteger(newLine)) &&
		(anchor.side === "base" ? oldLine : newLine) === anchor.line
	);
}

export function validComment(value: unknown): value is ReviewComment {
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
		validPosition(value.position, comparison, value) &&
		(basePath === undefined || (side === "base" && basePath !== path && validReference(comparison, basePath)))
	);
}

export function put(comments: readonly ReviewComment[], comment: ReviewComment) {
	const next = [...comments];
	const index = next.findIndex((prior) => matchesReviewAnchor(prior, comment));
	// A previously unseen draft may already use the editor's ID for a different (possibly stale) line.
	const collision = next.findIndex((prior) => prior.id === comment.id);
	const prior = next[collision];
	if (prior && collision !== index) next[collision] = { ...prior, id: crypto.randomUUID() };
	const position = mergeReviewPosition(comments[index]?.position, comment.position);
	next[index === -1 ? next.length : index] = position ? { ...comment, position } : comment;
	// Opening or finishing an unchanged inline editor only updates mode/editing metadata.
	return { comments: next, changed: comments[index]?.text !== comment.text };
}

export function mergeDraft(saved: Draft, draft: Draft): Draft {
	return {
		comments: draft.comments.reduce<readonly ReviewComment[]>(
			(comments, comment) => put(comments, comment).comments,
			saved.comments,
		),
		// Clearing temporary text cannot delete an instruction the editor has not seen yet.
		overallMessage: draft.overallMessage.trim() ? draft.overallMessage : saved.overallMessage,
	};
}

function decode(raw: string | null, accepts?: (comment: ReviewComment) => boolean) {
	let data: unknown;
	try {
		data = raw && JSON.parse(raw);
	} catch {
		data = null;
	}
	const comments: ReviewComment[] = [];
	if (!record(data) || data.version !== 1 || !Array.isArray(data.comments))
		return { comments, overallMessage: "", fields: undefined };
	for (const item of data.comments) {
		if (
			validComment(item) &&
			(!accepts || accepts(item)) &&
			!comments.some((prior) => prior.id === item.id || matchesReviewAnchor(prior, item))
		)
			comments.push(item);
	}
	return { comments, overallMessage: typeof data.overallMessage === "string" ? data.overallMessage : "", fields: data };
}

export function createDraftStorage(storage?: DraftStorage) {
	let reads = 0;
	let hydrated = false;
	let occurrence = 0;
	let warning: Warning | undefined;
	let unsaved = false;
	return {
		get hydrated() {
			return hydrated;
		},
		warning(kind?: Warning["kind"]) {
			// Dismissing a failed read must not acknowledge the first failed save.
			if (warning?.kind !== kind || warning?.unsaved !== unsaved)
				warning = kind && { kind, occurrence: ++occurrence, unsaved };
			return warning;
		},
		// Retry one unread key before the first write. After hydration, even a failed write
		// leaves memory authoritative: rereading could restore deleted notes or discard edits.
		read(key: string, accepts?: (comment: ReviewComment) => boolean) {
			if (hydrated || reads === 2) return;
			reads++;
			let raw: string | null;
			try {
				raw = (storage ?? globalThis.localStorage).getItem(key);
			} catch {
				return;
			}
			hydrated = true;
			return decode(raw, accepts);
		},
		write(key: string | undefined, draft: Draft, persist = hasContent(draft)): Warning["kind"] | undefined {
			unsaved = persist || hydrated;
			if (!key) return unsaved ? "unbound" : undefined;
			if (!hydrated) return "unavailable";
			try {
				const target = storage ?? globalThis.localStorage;
				if (!persist) target.removeItem(key);
				else target.setItem(key, JSON.stringify({ version: 1, ...draft }));
				unsaved = false;
			} catch {
				return "unavailable";
			}
		},
	};
}
