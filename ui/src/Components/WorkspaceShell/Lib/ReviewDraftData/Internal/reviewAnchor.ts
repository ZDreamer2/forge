import type { HistoricalComparisonIdentity } from "@forge/api-contract";
import { type ComparisonSelection, comparisonIdentity, sameHistoricalPin } from "../../../Internal/comparisonSelection";

export type ReviewDiffPosition = { oldPath?: string; oldLine?: number; newLine?: number };

// Raw View knows the rename but not the diff coordinates. Neither is part of citation identity.
export function mergeReviewPosition(previous?: ReviewDiffPosition, next?: ReviewDiffPosition) {
	const oldPath = next?.oldPath ?? previous?.oldPath;
	const oldLine = next?.oldLine ?? previous?.oldLine;
	const newLine = next?.newLine ?? previous?.newLine;
	if (oldPath === undefined && oldLine === undefined && newLine === undefined) return undefined;
	return {
		...(oldPath !== undefined && { oldPath }),
		...(oldLine !== undefined && { oldLine }),
		...(newLine !== undefined && { newLine }),
	};
}

export type ReviewAnchor = {
	position?: ReviewDiffPosition | undefined;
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
