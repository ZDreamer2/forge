import type { HistoricalComparisonIdentity } from "@forge/api-contract";
import { type ComparisonSelection, comparisonIdentity, sameHistoricalPin } from "../../../Internal/comparisonSelection";

export type ReviewAnchor = {
	comparison: ComparisonSelection;
	pin?: HistoricalComparisonIdentity | undefined;
	path: string;
	basePath?: string | undefined;
	side: "base" | "current";
	line: number;
	quote: string;
	mode: "unified" | "split" | "view";
};

export type ReviewComment = ReviewAnchor & {
	id: string;
	text: string;
	editing?: boolean | undefined;
};

export function matchesReviewAnchor(left: ReviewAnchor, right: ReviewAnchor) {
	// Mode records how to reopen the note, not which source line it belongs to.
	return (
		left.path === right.path &&
		left.basePath === right.basePath &&
		left.side === right.side &&
		left.line === right.line &&
		left.quote === right.quote &&
		comparisonIdentity(left.comparison) === comparisonIdentity(right.comparison) &&
		(left.comparison.kind === "working-changes" ||
			left.comparison.kind === "chunk-plan" ||
			sameHistoricalPin(left.pin, right.pin))
	);
}

export function reviewLocationLabel(anchor: ReviewAnchor) {
	return `${anchor.side === "base" ? "Before " : ""}L${anchor.line}`;
}

export function reviewCitedPath(anchor: ReviewAnchor) {
	return anchor.basePath ?? anchor.path;
}
