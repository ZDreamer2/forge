import type { HistoricalComparisonIdentity } from "@forge/api-contract";
import { useState, useSyncExternalStore } from "react";
import type { ActiveReviewDraft, ReviewComment } from "../Lib/ReviewDraftData/ReviewDraftData";
import { comparisonIdentity, sameHistoricalPin } from "./comparisonSelection";

type Jump = { comment: ReviewComment; occurrence: number; address: string | undefined };
type Notice = { error: string; address: string | undefined; commentId: string };

export function useReviewJump(
	store: ActiveReviewDraft,
	target: {
		address: string | undefined;
		identity: string;
		path: string | undefined;
		interrupted: boolean;
		settled: boolean;
		failed: boolean;
		pin: HistoricalComparisonIdentity | undefined;
		file: boolean;
	},
) {
	const [sequence, setSequence] = useState(0);
	const [state, setState] = useState<Jump | Notice>();
	const jump = state && "comment" in state ? state : undefined;
	const notice = state && "error" in state ? state : undefined;
	const removed = useSyncExternalStore(store.subscribe, () => {
		const cited = jump?.comment.id ?? notice?.commentId;
		if (!cited) return false;
		const draft = store.getSnapshot();
		return draft.suspended || !draft.comments.some(({ id }) => id === cited);
	});
	function cancel() {
		setState(undefined);
	}
	function resolve(occurrence: number, error?: string) {
		setState((current) => {
			if (!current || !("occurrence" in current) || current.occurrence !== occurrence) return current;
			return error ? { error, address: target.address, commentId: current.comment.id } : undefined;
		});
	}
	if (notice && (removed || notice.address !== target.address)) cancel();
	let request: Jump | undefined;
	if (jump) {
		const { comment } = jump;
		const arrived = target.identity === comparisonIdentity(comment.comparison) && target.path === comment.path;
		// Allow the router to commit after a query update, but don't replay after Back to the departure address.
		if (target.interrupted || removed || (!arrived && jump.address !== target.address)) cancel();
		else if (arrived && jump.address !== target.address) setState({ ...jump, address: target.address });
		else if (arrived && target.settled) {
			if (target.failed) resolve(jump.occurrence, "Could not jump: the comparison could not be loaded.");
			else if (comment.pin && !sameHistoricalPin(comment.pin, target.pin))
				resolve(jump.occurrence, "Could not jump: the comparison revision changed.");
			else if (!target.file) resolve(jump.occurrence, "Could not jump: the cited file is no longer available.");
			else request = jump;
		}
	}
	return {
		sequence,
		start(comment: ReviewComment) {
			const occurrence = sequence + 1;
			setSequence(occurrence);
			setState({ comment, occurrence, address: target.address });
		},
		cancel,
		resolve,
		request,
		error: notice?.error,
	};
}
