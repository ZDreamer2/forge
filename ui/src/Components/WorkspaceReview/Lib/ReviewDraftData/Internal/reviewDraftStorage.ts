import type { WorkspaceAgentSendResult } from "@forge/api-contract";
import { type ComparisonSelection, parseAddress } from "../../../Internal/comparisonSelection";
import { sendWorkspaceAgentMessage } from "../../WorkspaceAgentsData/WorkspaceAgentsData";
import { readWorkspaceRoot } from "../../WorkspaceData/WorkspaceData";
import { matchesReviewAnchor, type ReviewComment } from "./reviewAnchor";

export type ReviewRecipient = { coreId: string; address: string };
export type ReviewSubmission = {
	status: "idle" | "sending" | WorkspaceAgentSendResult["status"];
	occurrence: number;
	message: string;
};

type PendingSend = ReviewRecipient & { tabName: string };
type Draft = { comments: readonly ReviewComment[]; overallMessage: string; recipient?: ReviewRecipient | undefined };
type Warning = { kind: "unbound" | "unavailable" | "checkout-mismatch"; occurrence: number };
type Snapshot = Draft & {
	bound: boolean;
	suspended: boolean;
	warning: Warning | undefined;
	submission: ReviewSubmission;
	sending: boolean;
};
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const idleSubmission: ReviewSubmission = { status: "idle", occurrence: 0, message: "" };
const uncertain = "Delivery is uncertain. Check the terminal before resending.";
const empty: Draft = { comments: [], overallMessage: "" };

function interrupted({ tabName, address }: PendingSend) {
	return `${tabName} (${address}): ${uncertain}`;
}

function hasContent(draft: Draft) {
	return draft.comments.length > 0 || !!draft.overallMessage.trim();
}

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
		return (
			pin.iid === comparison.iid &&
			positiveInteger(pin.versionId) &&
			nonblank(pin.base) &&
			(pin.mergeResult === undefined || pin.mergeResult === true)
		);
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

function readRecipient(value: unknown): ReviewRecipient | undefined {
	if (record(value) && nonblank(value.coreId) && nonblank(value.address))
		return { coreId: value.coreId, address: value.address };
}

function decode(raw: string | null): Draft & { pendingSend?: PendingSend | undefined } {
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
	const draft = { comments, overallMessage: typeof data.overallMessage === "string" ? data.overallMessage : "" };
	if (!hasContent(draft)) return draft;
	const target = readRecipient(data.pendingSend);
	const pendingSend =
		target && record(data.pendingSend) && nonblank(data.pendingSend.tabName)
			? { ...target, tabName: data.pendingSend.tabName }
			: undefined;
	return { ...draft, recipient: readRecipient(data.recipient) ?? (pendingSend && target), pendingSend };
}

function put(comments: readonly ReviewComment[], comment: ReviewComment) {
	const next = [...comments];
	const index = next.findIndex((prior) => matchesReviewAnchor(prior, comment));
	// A previously unseen draft may already use the editor's ID for a different (possibly stale) line.
	const collision = next.findIndex((prior) => prior.id === comment.id);
	const prior = next[collision];
	if (prior && collision !== index) next[collision] = { ...prior, id: crypto.randomUUID() };
	next[index === -1 ? next.length : index] = comment;
	// Opening or finishing an unchanged inline editor only updates mode/editing metadata.
	return { comments: next, changed: comments[index]?.text !== comment.text };
}

export function createReviewDraftStore(
	storage?: DraftStorage,
	send = sendWorkspaceAgentMessage,
	currentRoot = readWorkspaceRoot,
) {
	const listeners = new Set<() => void>();
	let key: string | undefined;
	let draft = empty;
	let hydrated = false;
	let reads = 0;
	let occurrence = 0;
	let submission = idleSubmission;
	let pendingSend: PendingSend | undefined;
	let snapshot: Snapshot = { ...empty, bound: false, suspended: false, warning: undefined, submission, sending: false };

	function setSubmission(status: ReviewSubmission["status"], message = "", pending?: PendingSend) {
		submission = { status, message, occurrence: submission.occurrence + 1 };
		pendingSend = pending;
	}

	function publish(kind?: Warning["kind"]) {
		// A send may settle after a checkout change. Show its outcome without ever resuming this checkout.
		const suspended = snapshot.suspended || kind === "checkout-mismatch";
		const warning = snapshot.suspended
			? snapshot.warning
			: kind && (snapshot.warning?.kind === kind ? snapshot.warning : { kind, occurrence: ++occurrence });
		snapshot = {
			...(suspended ? empty : draft),
			bound: !!key,
			suspended,
			warning,
			submission,
			sending: submission.status === "sending",
		};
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
			comments: draft.comments.reduce<readonly ReviewComment[]>(
				(comments, comment) => put(comments, comment).comments,
				saved.comments,
			),
			// Clearing temporary text cannot delete an instruction the editor has not seen yet.
			overallMessage: draft.overallMessage.trim() ? draft.overallMessage : saved.overallMessage,
			recipient: draft.recipient ?? saved.recipient,
		};
		// Pre-identity edits cannot acknowledge an interruption the editor hasn't seen yet.
		if (saved.pendingSend) setSubmission("uncertain", interrupted(saved.pendingSend), saved.pendingSend);
		hydrated = true;
		return true;
	}

	function save() {
		if (snapshot.suspended) return publish();
		if (!key) return publish(hasContent(draft) ? "unbound" : undefined);
		if (!hydrated && (submission.status === "sending" || !hydrate(key))) return publish("unavailable");
		try {
			const target = storage ?? globalThis.localStorage;
			if (!hasContent(draft)) target.removeItem(key);
			else target.setItem(key, JSON.stringify({ version: 1, ...draft, pendingSend }));
		} catch {
			return publish("unavailable");
		}
		publish();
	}

	function storageKey(root: string) {
		return `forge-workspace-review-draft:v1:${root}`;
	}

	function bind(root: string) {
		if (!root || snapshot.suspended) return;
		const name = storageKey(root);
		if (key === name) return;
		if (key) return publish("checkout-mismatch");
		if (snapshot.sending) return;
		key = name;
		const pending = hasContent(draft);
		hydrate(name);
		if (pending) save();
		else publish(hydrated ? undefined : "unavailable");
	}

	function edit(next: Draft, changed = true) {
		draft = hasContent(next) ? next : { ...next, recipient: undefined };
		if (changed && submission.status !== "idle") setSubmission("idle");
		save();
	}

	function remove(id: string) {
		if (snapshot.suspended || snapshot.sending) return;
		const comments = draft.comments.filter((item) => item.id !== id);
		if (comments.length === draft.comments.length) return;
		edit({ ...draft, comments });
	}

	function upsert(comment: ReviewComment) {
		if (snapshot.suspended || snapshot.sending) return;
		if (!comment.text.trim()) return remove(comment.id);
		if (!validComment(comment)) return;
		const { comments, changed } = put(draft.comments, comment);
		edit({ ...draft, comments }, changed);
	}

	function setOverallMessage(text: string) {
		if (snapshot.suspended || snapshot.sending || text === draft.overallMessage) return;
		edit({ ...draft, overallMessage: text });
	}

	function setRecipient({ coreId, address }: ReviewRecipient) {
		if (snapshot.suspended || snapshot.sending || !hasContent(draft) || !nonblank(coreId) || !nonblank(address)) return;
		if (draft.recipient?.coreId === coreId && draft.recipient.address === address) return;
		if (submission.status === "rejected") setSubmission("idle");
		draft = { ...draft, recipient: { coreId, address } };
		save();
	}

	async function submit(text: string, tabName: string) {
		const { recipient } = draft;
		if (!snapshot.bound || snapshot.suspended || snapshot.sending) return;
		if (!recipient || !draft.comments.length || !text.trim() || !tabName.trim()) return;
		const pending = { ...recipient, tabName };
		// Discovery follows the server at this origin, which may have changed checkouts since bind.
		// Lock now, but don't replace an earlier interruption marker until we're ready to dispatch.
		setSubmission("sending", `Sending review to ${tabName}…`, pendingSend);
		publish(snapshot.warning?.kind);
		let root: string | undefined;
		try {
			root = await currentRoot();
		} catch {
			// No POST has been attempted. Keep the draft available for a manual retry.
		}
		const mismatch = nonblank(root) && storageKey(root) !== key;
		if (!nonblank(root) || mismatch || snapshot.suspended) {
			const refusal = "Review not sent. Could not verify the workspace checkout.";
			if (pendingSend) setSubmission("uncertain", `${refusal} ${interrupted(pendingSend)}`, pendingSend);
			else setSubmission("rejected", refusal);
			return publish(mismatch ? "checkout-mismatch" : snapshot.warning?.kind);
		}
		pendingSend = pending;
		save();

		let result: WorkspaceAgentSendResult;
		try {
			result = await send({ ...recipient, text });
		} catch {
			result = { status: "uncertain", diagnostic: uncertain };
		}
		if (result.status === "accepted") {
			draft = empty;
			setSubmission("accepted", `Sent to ${result.tabName}.`);
		} else if (result.status === "rejected") {
			setSubmission("rejected", result.diagnostic);
		} else {
			setSubmission("uncertain", interrupted(pending), pending);
		}
		save();
	}

	function dismissSubmission(expected?: number) {
		if (snapshot.sending || submission.status === "idle") return;
		if (expected !== undefined && expected !== submission.occurrence) return;
		const persisted = !!pendingSend;
		setSubmission("idle");
		if (persisted) save();
		else publish(snapshot.warning?.kind);
	}

	return {
		bind,
		setRecipient,
		submit,
		dismissSubmission,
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
