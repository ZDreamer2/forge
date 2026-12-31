import type { WorkspaceAgentSendResult } from "@forge/api-contract";
import { sendWorkspaceAgentMessage } from "../../WorkspaceAgentsData/WorkspaceAgentsData";
import { readWorkspaceRoot } from "../../WorkspaceData/WorkspaceData";
import {
	createDraftStorage,
	type DraftStorage,
	hasContent,
	mergeDraft,
	nonblank,
	put,
	record,
	validComment,
	type Warning,
} from "./draftCore";
import type { ReviewComment } from "./reviewAnchor";

export type ReviewRecipient = { coreId: string; address: string };
export type ReviewSubmission = {
	status: "idle" | "sending" | WorkspaceAgentSendResult["status"];
	occurrence: number;
	message: string;
};

type PendingSend = ReviewRecipient & { tabName: string };
type Draft = { comments: readonly ReviewComment[]; overallMessage: string; recipient?: ReviewRecipient | undefined };
type Snapshot = Draft & {
	bound: boolean;
	suspended: boolean;
	warning: Warning | undefined;
	submission: ReviewSubmission;
	sending: boolean;
};
export const idleSubmission: ReviewSubmission = { status: "idle", occurrence: 0, message: "" };
const uncertain = "Delivery is uncertain. Check the terminal before resending.";
const empty: Draft = { comments: [], overallMessage: "" };

function interrupted({ tabName, address }: PendingSend) {
	return `${tabName} (${address}): ${uncertain}`;
}

function readRecipient(value: unknown): ReviewRecipient | undefined {
	if (record(value) && nonblank(value.coreId) && nonblank(value.address))
		return { coreId: value.coreId, address: value.address };
}

export function createReviewDraftStore(
	storage?: DraftStorage,
	send = sendWorkspaceAgentMessage,
	currentRoot = readWorkspaceRoot,
) {
	const listeners = new Set<() => void>();
	let key: string | undefined;
	let draft = empty;
	const persistence = createDraftStorage(storage);
	let rewriting: { id: string; recipient: ReviewRecipient } | undefined;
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
		const warning = persistence.warning(suspended ? "checkout-mismatch" : kind);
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
		const saved = persistence.read(name);
		if (!saved) return;
		const fields = hasContent(saved) ? saved.fields : undefined;
		const pending = fields?.pendingSend;
		const target = readRecipient(pending);
		// Pre-identity edits cannot acknowledge an interruption the editor hasn't seen yet.
		if (target && record(pending) && nonblank(pending.tabName)) {
			const marker = { ...target, tabName: pending.tabName };
			setSubmission("uncertain", interrupted(marker), marker);
		}
		draft = {
			...mergeDraft(saved, draft),
			recipient: draft.recipient ?? readRecipient(fields?.recipient) ?? (pendingSend && target),
		};
	}

	function save() {
		if (snapshot.suspended) return publish();
		if (key && !persistence.hydrated && submission.status !== "sending") hydrate(key);
		const payload = { ...draft, pendingSend };
		publish(persistence.write(key, payload));
	}

	function storageKey(root: string) {
		return `forge-workspace-review-draft:v1:${root}`;
	}

	function suspend() {
		if (!snapshot.suspended) publish("checkout-mismatch");
	}

	function bind(root: string) {
		if (!root || snapshot.suspended) return;
		const name = storageKey(root);
		if (key === name) return;
		if (key) return suspend();
		if (snapshot.sending) return;
		key = name;
		const pending = hasContent(draft);
		hydrate(name);
		if (pending) save();
		else publish(persistence.hydrated ? undefined : "unavailable");
	}

	function edit(next: Draft, changed = true) {
		draft = hasContent(next) ? next : { ...next, recipient: undefined };
		if (changed && submission.status !== "idle") setSubmission("idle");
		save();
	}

	function remove(id: string) {
		if (snapshot.suspended || snapshot.sending) return;
		if (rewriting?.id === id) rewriting = undefined;
		drop(id);
	}

	function drop(id: string) {
		const comments = draft.comments.filter((item) => item.id !== id);
		if (comments.length === draft.comments.length) return;
		edit({ ...draft, comments });
	}

	function upsert(comment: ReviewComment) {
		if (snapshot.suspended || snapshot.sending) return;
		if (comment.comparison.kind === "gitlab-mr") return;
		if (!comment.text.trim()) {
			// Clearing a textarea is not an explicit removal. Only retyping in that same editor
			// can restore the recipient of an otherwise empty round, never a reload or new note.
			if (
				draft.comments.length === 1 &&
				draft.comments[0]?.id === comment.id &&
				!draft.overallMessage.trim() &&
				draft.recipient
			)
				rewriting = { id: comment.id, recipient: draft.recipient };
			return drop(comment.id);
		}
		if (!validComment(comment)) return;
		const { comments, changed } = put(draft.comments, comment);
		const recipient = draft.recipient ?? (rewriting?.id === comment.id ? rewriting.recipient : undefined);
		rewriting = undefined;
		edit({ ...draft, comments, recipient }, changed);
	}

	function setOverallMessage(text: string) {
		if (snapshot.suspended || snapshot.sending || text === draft.overallMessage) return;
		if (text.trim()) rewriting = undefined;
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
		if (draft.comments.some(({ comparison }) => comparison.kind === "gitlab-mr")) return;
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
		kind: "local" as const,
		bind,
		suspend,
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
