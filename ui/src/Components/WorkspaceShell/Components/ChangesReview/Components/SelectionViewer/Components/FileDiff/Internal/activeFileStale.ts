import type { FileDiffMetadata } from "@pierre/diffs";
import { createContext, useContext, useLayoutEffect, useMemo } from "react";
import type { ComparisonSelection } from "../../../../../../../Internal/comparisonSelection";
import type { ReviewComment } from "../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import { type AnchorEvaluation, anchorEvaluation, type FileObservation } from "./anchorEvaluation";

export const ActiveFileContext = createContext<AnchorEvaluation | undefined>(undefined);
export const PublishFileContext = createContext<(active: AnchorEvaluation | undefined) => void>(() => {});

export function useActiveFileStale(): (comment: ReviewComment) => "match" | "stale" | "unobserved" {
	return useContext(ActiveFileContext)?.evaluate ?? (() => "unobserved");
}

export function useObservedAnchors(
	comparison: ComparisonSelection,
	path: string,
	observation: FileObservation | undefined,
	settled: boolean,
	model?: FileDiffMetadata,
) {
	const publish = useContext(PublishFileContext);
	// memo-reason: share one file split across all projections and publish only observation changes,
	// not every render caused by editing a draft or changing presentation.
	const anchors = useMemo(
		() => anchorEvaluation(comparison, path, observation, model),
		[comparison, path, observation, model],
	);
	useLayoutEffect(() => {
		if (!settled || !observation) return;
		publish(anchors);
		return () => publish(undefined);
	}, [publish, settled, observation, anchors]);
	return anchors;
}
