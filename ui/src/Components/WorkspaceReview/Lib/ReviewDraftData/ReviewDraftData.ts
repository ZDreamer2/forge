import { createContext, useContext, useSyncExternalStore } from "react";
import {
	matchesReviewAnchor,
	type ReviewAnchor,
	type ReviewComment,
	reviewCitedPath,
	reviewLocationLabel,
} from "./Internal/reviewAnchor";
import {
	createReviewDraftStore,
	idleSubmission,
	type ReviewRecipient,
	type ReviewSubmission,
} from "./Internal/reviewDraftStorage";

export { formatReviewMessage, groupReviewComments, reviewName, reviewSourceLabel } from "./Internal/reviewFormat";
export {
	createReviewDraftStore,
	matchesReviewAnchor,
	type ReviewAnchor,
	type ReviewComment,
	type ReviewRecipient,
	type ReviewSubmission,
	reviewCitedPath,
	reviewLocationLabel,
};

export type ReviewDraftStore = ReturnType<typeof createReviewDraftStore>;
export const ReviewDraftContext = createContext<ReviewDraftStore | null>(null);

const noComments: readonly ReviewComment[] = [];
const noSubscription = () => () => {};
const noSnapshot = () => null;

export function useReviewDraft() {
	const store = useContext(ReviewDraftContext);
	const draft = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getSnapshot ?? noSnapshot);
	return {
		store,
		comments: draft?.comments ?? noComments,
		overallMessage: draft?.overallMessage ?? "",
		bound: draft?.bound ?? false,
		recipient: draft?.recipient,
		submission: draft?.submission ?? idleSubmission,
		sending: draft?.sending ?? false,
		suspended: draft?.suspended ?? false,
	};
}
