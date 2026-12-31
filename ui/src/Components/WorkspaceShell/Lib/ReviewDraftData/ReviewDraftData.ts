import { createContext, useContext, useSyncExternalStore } from "react";
import {
	matchesReviewAnchor,
	mergeReviewPosition,
	type ReviewAnchor,
	type ReviewComment,
	type ReviewDiffPosition,
	reviewCitedPath,
	reviewLocationLabel,
} from "./Internal/reviewAnchor";
import {
	type ActiveReviewDraft,
	createWorkspaceReviewDrafts,
	type MrDraftStore,
	type ReviewDraftStore,
} from "./Internal/workspaceReviewDrafts";

export type { MrReviewAction, MrReviewSubmission } from "./Internal/mrDraftStore";
export { createReviewDraftStore, type ReviewRecipient, type ReviewSubmission } from "./Internal/reviewDraftStorage";
export { formatReviewMessage, groupReviewComments, reviewName, reviewSourceLabel } from "./Internal/reviewFormat";
export {
	type ActiveReviewDraft,
	createWorkspaceReviewDrafts,
	type MrDraftStore,
	matchesReviewAnchor,
	mergeReviewPosition,
	type ReviewAnchor,
	type ReviewComment,
	type ReviewDiffPosition,
	type ReviewDraftStore,
	reviewCitedPath,
	reviewLocationLabel,
};
export type WorkspaceReviewDrafts = ReturnType<typeof createWorkspaceReviewDrafts>;
export const ReviewDraftContext = createContext<ActiveReviewDraft | null>(null);

const noComments: readonly ReviewComment[] = [];
const noop = () => {};
const noSubscription = () => noop;
const noSnapshot = () => null;

export function useReviewDraft() {
	const store = useContext(ReviewDraftContext);
	const draft = useSyncExternalStore<ReturnType<ActiveReviewDraft["getSnapshot"]> | null>(
		store?.subscribe ?? noSubscription,
		store?.getSnapshot ?? noSnapshot,
	);
	return {
		comments: draft?.comments ?? noComments,
		overallMessage: draft?.overallMessage ?? "",
		bound: draft?.bound ?? false,
		sending: draft?.sending ?? false,
		suspended: draft?.suspended ?? false,
	};
}

export function useCommentDraft() {
	const store = useContext(ReviewDraftContext);
	const { comments, sending, suspended } = useReviewDraft();
	return {
		comments,
		locked: sending,
		suspended: !store || suspended,
		upsert: store?.upsert ?? noop,
		remove: store?.remove ?? noop,
	};
}
