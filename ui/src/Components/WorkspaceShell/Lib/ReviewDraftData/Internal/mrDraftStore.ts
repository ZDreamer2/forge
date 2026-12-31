import type {
	GitLabMrReviewActionStatus,
	GitLabMrReviewComment,
	GitLabMrReviewInput,
	GitLabMrReviewResult,
	GitLabMrSelection,
} from "@forge/api-contract";
import { readWorkspaceRoot } from "../../WorkspaceData/WorkspaceData";
import {
	createDraftStorage,
	type Draft,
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
import { groupReviewComments } from "./reviewFormat";
import { submitGitLabMrReview, uncertainReview } from "./submitGitLabMrReview";

export type MrReviewAction = GitLabMrReviewInput["action"];
type PendingSend = { action: MrReviewAction };
type SubmissionState =
	| { status: "idle" }
	| { status: "sending" }
	| { status: "uncertain" }
	| { status: "rejected" }
	| { status: "submitted"; actionStatus: GitLabMrReviewActionStatus; fallbackCount: number };
export type MrReviewSubmission = SubmissionState & { occurrence: number; message: string };
type Snapshot = Draft & {
	bound: boolean;
	suspended: boolean;
	sending: boolean;
	submission: MrReviewSubmission;
	warning: Warning | undefined;
};
const empty: Draft = { comments: [], overallMessage: "" };
const actionLabels = { comment: "Comment only", draft: "Make MR draft", approve: "Approve" };

function uncertain(submission: MrReviewSubmission) {
	return (
		submission.status === "uncertain" || (submission.status === "submitted" && submission.actionStatus === "uncertain")
	);
}

function submittedMessage(
	input: GitLabMrReviewInput,
	{ actionStatus, fallbackCount, diagnostic }: Extract<GitLabMrReviewResult, { status: "submitted" }>,
) {
	const parts: string[] = [];
	if (input.comments.length || input.overallComment) parts.push("Review submitted.");
	if (fallbackCount)
		parts.push(`${fallbackCount} ${fallbackCount === 1 ? "comment" : "comments"} included in the general note.`);
	const approve = input.action === "approve";
	const action = approve ? "Approval" : "Make MR draft";
	if (actionStatus === "applied") parts.push(approve ? "MR approved." : "MR marked as draft.");
	if (actionStatus === "already_draft") parts.push("MR was already a draft.");
	if (actionStatus === "failed") parts.push(`${action} failed.`);
	if (actionStatus === "uncertain") parts.push(`${action} is uncertain.`);
	if (diagnostic) parts.push(diagnostic);
	if (actionStatus === "uncertain" && !diagnostic?.includes("GitLab")) parts.push("Check GitLab before retrying.");
	return parts.join(" ");
}

function serializeComments(comments: readonly ReviewComment[], orderedIds?: readonly string[]) {
	// The dialog preserves row order while blank notes are removed and retyped. Only the store supplies content.
	const rows = new Map<string, ReviewComment | undefined>(orderedIds?.map((id) => [id, undefined]));
	for (const comment of comments) rows.set(comment.id, comment);
	const groups = groupReviewComments([...rows.values()].filter((row) => row !== undefined));
	const result: GitLabMrReviewComment[] = [];
	for (const group of groups.values()) {
		for (const { path, basePath, position, side, line, quote, text, pin } of group) {
			if (pin?.kind !== "gitlab-mr") return;
			const oldPath = position?.oldPath ?? basePath;
			result.push({
				path,
				...(oldPath !== undefined && { oldPath }),
				side,
				line,
				...(position?.oldLine !== undefined && { oldLine: position.oldLine }),
				...(position?.newLine !== undefined && { newLine: position.newLine }),
				quote,
				text,
				versionId: pin.versionId,
			});
		}
	}
	return result;
}

export function createMrDraftStore(
	{ repository, iid }: GitLabMrSelection,
	storage?: DraftStorage,
	sendMr = submitGitLabMrReview,
	currentRoot = readWorkspaceRoot,
) {
	const persistence = createDraftStorage(storage);
	const listeners = new Set<() => void>();
	let key: string | undefined;
	let draft = empty;
	let pendingSend: PendingSend | undefined;
	let submission: MrReviewSubmission = { status: "idle", occurrence: 0, message: "" };
	let snapshot: Snapshot = { ...empty, bound: false, suspended: false, sending: false, submission, warning: undefined };

	function setSubmission(state: SubmissionState, message = "") {
		submission = { ...state, message, occurrence: submission.occurrence + 1 };
	}
	function accepts({ comparison }: ReviewComment) {
		return comparison.kind === "gitlab-mr" && comparison.repository === repository && comparison.iid === iid;
	}
	function publish(kind?: Warning["kind"]) {
		const suspended = snapshot.suspended || kind === "checkout-mismatch";
		snapshot = {
			...(suspended ? empty : draft),
			bound: !!key,
			suspended,
			sending: submission.status === "sending",
			submission,
			warning: persistence.warning(suspended ? "checkout-mismatch" : kind),
		};
		for (const listener of listeners) listener();
	}
	function hydrate(name: string) {
		const saved = persistence.read(name, accepts);
		if (!saved) return false;
		const pending = saved.fields?.pendingSend;
		// An interrupted Draft or Approve can be the only thing saved. It is not a new action selection.
		if (
			record(pending) &&
			(pending.action === "comment" || pending.action === "draft" || pending.action === "approve")
		) {
			pendingSend = { action: pending.action };
			setSubmission({ status: "uncertain" }, `${actionLabels[pending.action]}: ${uncertainReview.diagnostic}`);
		}
		draft = mergeDraft(saved, draft);
		return hasContent(saved) || !!pendingSend;
	}
	function save() {
		if (snapshot.suspended) return publish();
		if (key && !persistence.hydrated && submission.status !== "sending") hydrate(key);
		const content = hasContent(draft);
		const payload = { ...(content ? draft : empty), pendingSend };
		publish(persistence.write(key, payload, content || !!pendingSend));
	}
	function storageKey(root: string) {
		return `forge-mr-review-draft:v1:${JSON.stringify([root, repository, iid])}`;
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
	function suspend() {
		if (!snapshot.suspended) publish("checkout-mismatch");
	}
	function edit(next: Draft, changed = true) {
		draft = next;
		if (changed && submission.status !== "idle" && !uncertain(submission)) setSubmission({ status: "idle" });
		save();
	}
	function remove(id: string) {
		if (snapshot.suspended || snapshot.sending) return;
		const comments = draft.comments.filter((item) => item.id !== id);
		if (comments.length === draft.comments.length) return;
		edit({ ...draft, comments });
	}
	function upsert(comment: ReviewComment) {
		if (snapshot.suspended || snapshot.sending || !accepts(comment)) return;
		if (!comment.text.trim()) return remove(comment.id);
		if (!validComment(comment)) return;
		const { comments, changed } = put(draft.comments, comment);
		edit({ ...draft, comments }, changed);
	}
	function setOverallMessage(overallMessage: string) {
		if (snapshot.suspended || snapshot.sending || overallMessage === draft.overallMessage) return;
		edit({ ...draft, overallMessage });
	}

	async function submit(versionId: number, action: MrReviewAction, orderedIds?: readonly string[]) {
		if (!key || snapshot.suspended || snapshot.sending || !Number.isSafeInteger(versionId) || versionId <= 0) return;
		if (action === "comment" && !hasContent(draft)) return;
		// An action-only send must not silently submit (or overwrite) work missed by the initial read.
		const unread = !persistence.hydrated;
		if (unread && hydrate(key)) return publish();
		const comments = serializeComments(draft.comments, orderedIds);
		if (!comments) return;
		const input: GitLabMrReviewInput = {
			repository,
			iid,
			versionId,
			action,
			comments,
			...(draft.overallMessage.trim() && { overallComment: draft.overallMessage }),
		};
		const previous = submission;
		setSubmission({ status: "sending" }, "Submitting review…");
		publish(unread && persistence.hydrated ? undefined : snapshot.warning?.kind);
		let root: string | undefined;
		try {
			root = await currentRoot();
		} catch {
			// No dispatch: keep any earlier uncertain outcome and its marker intact.
		}
		const mismatch = nonblank(root) && storageKey(root) !== key;
		if (!nonblank(root) || mismatch || snapshot.suspended) {
			const refusal = "Review not submitted. Could not verify the workspace checkout.";
			if (uncertain(previous)) {
				setSubmission(
					previous,
					previous.message.startsWith(refusal) ? previous.message : `${refusal} ${previous.message}`,
				);
			} else setSubmission({ status: "rejected" }, refusal);
			return publish(mismatch ? "checkout-mismatch" : snapshot.warning?.kind);
		}
		pendingSend = { action };
		save();
		let result: GitLabMrReviewResult;
		try {
			result = await sendMr(input);
		} catch {
			result = uncertainReview;
		}
		if (result.status !== "uncertain") pendingSend = undefined;
		if (result.status === "submitted") {
			// Publication is final even when the subsequent MR action fails or loses its response.
			draft = empty;
			const { status, actionStatus, fallbackCount } = result;
			setSubmission({ status, actionStatus, fallbackCount }, submittedMessage(input, result));
		} else if (result.status === "rejected") {
			setSubmission({ status: "rejected" }, `Review not submitted. ${result.diagnostic}`);
		} else {
			setSubmission({ status: "uncertain" }, `${actionLabels[action]}: ${result.diagnostic}`);
		}
		save();
	}

	function dismissSubmission(expected?: number) {
		if (snapshot.sending || submission.status === "idle") return;
		if (expected !== undefined && expected !== submission.occurrence) return;
		setSubmission({ status: "idle" });
		if (!pendingSend) return publish(snapshot.warning?.kind);
		pendingSend = undefined;
		save();
	}

	return {
		kind: "gitlab-mr" as const,
		repository,
		iid,
		bind,
		suspend,
		submit,
		dismissSubmission,
		upsert,
		remove,
		setOverallMessage,
		getSnapshot: () => snapshot,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
