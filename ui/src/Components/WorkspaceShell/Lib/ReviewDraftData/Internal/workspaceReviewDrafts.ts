import type { GitLabMrSelection } from "@forge/api-contract";
import type { DraftStorage, Warning } from "./draftCore";
import { createMrDraftStore, type MrReviewSubmission } from "./mrDraftStore";
import { createReviewDraftStore, type ReviewSubmission } from "./reviewDraftStorage";
import type { submitGitLabMrReview } from "./submitGitLabMrReview";

export type MrDraftStore = ReturnType<typeof createMrDraftStore>;
export type ReviewDraftStore = ReturnType<typeof createReviewDraftStore>;
export type ActiveReviewDraft = ReviewDraftStore | MrDraftStore;
type ScopedWarning = { store: ActiveReviewDraft; warning: Warning };
type Submission = ReviewSubmission | MrReviewSubmission;
type ActiveSubmission = Submission & { status: Exclude<Submission["status"], "idle"> };
type ScopedSubmission = { store: ActiveReviewDraft; submission: ActiveSubmission };

function active(submission: Submission): submission is ActiveSubmission {
	return submission.status !== "idle";
}

export function createWorkspaceReviewDrafts(
	storage?: DraftStorage,
	send?: Parameters<typeof createReviewDraftStore>[1],
	currentRoot?: Parameters<typeof createReviewDraftStore>[2],
	sendMr?: typeof submitGitLabMrReview,
) {
	const local = createReviewDraftStore(storage, send, currentRoot);
	const mrs = new Map<string, MrDraftStore>();
	const listeners = new Set<() => void>();
	let warnings: readonly ScopedWarning[] = [];
	let submissions: readonly ScopedSubmission[] = [];

	function track(store: ActiveReviewDraft) {
		store.subscribe(() => {
			const snapshot = store.getSnapshot();
			// A pre-send check in any scope can discover a new checkout before Refresh. Local owns the notice.
			if (snapshot.suspended) {
				if (store === local) for (const mr of mrs.values()) mr.suspend();
				else local.suspend();
			}
			const warning = snapshot.suspended && store !== local ? undefined : snapshot.warning;
			const submission = active(snapshot.submission) ? snapshot.submission : undefined;
			const warningChanged = warnings.find((entry) => entry.store === store)?.warning !== warning;
			const submissionChanged = submissions.find((entry) => entry.store === store)?.submission !== submission;
			if (warningChanged) {
				const next = warnings.filter((entry) => entry.store !== store);
				if (warning) next.push({ store, warning });
				warnings = next;
			}
			if (submissionChanged) {
				const next = submissions.filter((entry) => entry.store !== store);
				if (submission) next.push({ store, submission });
				submissions = next;
			}
			if (warningChanged || submissionChanged) for (const listener of listeners) listener();
		});
	}
	track(local);

	function mr(selection: GitLabMrSelection) {
		const id = JSON.stringify([selection.repository, selection.iid]);
		let store = mrs.get(id);
		if (!store) {
			store = createMrDraftStore(selection, storage, sendMr, currentRoot);
			mrs.set(id, store);
			if (local.getSnapshot().suspended) store.suspend();
			else track(store);
		}
		return store;
	}
	function bind(root: string) {
		local.bind(root);
		// Render can allocate another scope after the first bind. Only the layout effect reads storage.
		if (!local.getSnapshot().suspended) for (const store of mrs.values()) store.bind(root);
	}
	return {
		local,
		mr,
		bind,
		getWarnings: () => warnings,
		getSubmissions: () => submissions,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
