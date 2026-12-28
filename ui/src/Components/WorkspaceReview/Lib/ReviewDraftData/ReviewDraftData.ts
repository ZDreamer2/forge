import { createContext, useContext, useSyncExternalStore } from "react";
import {
	matchesReviewAnchor,
	type ReviewAnchor,
	type ReviewComment,
	reviewCitedPath,
	reviewLocationLabel,
} from "./Internal/reviewAnchor";
import { createReviewDraftStore } from "./Internal/reviewDraftStorage";

export { formatReviewMessage, groupReviewComments, reviewName, reviewSourceLabel } from "./Internal/reviewFormat";
export {
	createReviewDraftStore,
	matchesReviewAnchor,
	type ReviewAnchor,
	type ReviewComment,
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
		suspended: draft?.suspended ?? false,
	};
}
