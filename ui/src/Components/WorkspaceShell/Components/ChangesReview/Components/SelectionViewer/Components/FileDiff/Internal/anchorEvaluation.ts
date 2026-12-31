import type { WorkspaceFileContent, WorkspaceFileDiff } from "@forge/api-contract";
import type { FileDiffMetadata } from "@pierre/diffs";
import {
	type ComparisonSelection,
	comparisonIdentity,
	sameHistoricalPin,
} from "../../../../../../../Internal/comparisonSelection";
import { mergeReviewPosition, type ReviewAnchor } from "../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import { diffPosition, diffQuote, fileLines } from "./lineQuotes";

export type FileObservation = WorkspaceFileDiff | WorkspaceFileContent;
export type AnchorEvaluation = ReturnType<typeof anchorEvaluation>;

// A not_changed response carries no path. Scope every verdict to the requested file,
// including failures that cannot produce an inline anchor.
export function anchorEvaluation(
	comparison: ComparisonSelection,
	path: string,
	observation: FileObservation | undefined,
	model?: FileDiffMetadata,
) {
	const identity = comparisonIdentity(comparison);
	const lines = observation?.kind === "text" && "content" in observation ? fileLines(observation.content) : undefined;
	const firstDivergence: Partial<Record<ReviewAnchor["side"], number>> = {};
	function diverged(comment: ReviewAnchor, source: string | string[]) {
		const line = firstDivergence[comment.side] ?? firstLoneCR(source);
		firstDivergence[comment.side] = line;
		return comment.line >= line;
	}
	const oldPath =
		observation && "base" in observation && observation.base.path !== path ? observation.base.path : undefined;
	function basePath(side: ReviewAnchor["side"]) {
		return side === "base" ? oldPath : undefined;
	}
	function quoteAt(side: ReviewAnchor["side"], line: number) {
		if (observation?.kind !== "text") return;
		if ("side" in observation) return observation.side === side ? lines?.[line - 1] : undefined;
		return model && diffQuote(model, side, line);
	}
	function anchor(side: ReviewAnchor["side"], line: number, mode: ReviewAnchor["mode"]): ReviewAnchor | undefined {
		const quote = quoteAt(side, line);
		if (observation?.kind !== "text" || quote === undefined) return;
		const position =
			comparison.kind === "gitlab-mr"
				? mergeReviewPosition(
						oldPath === undefined ? undefined : { oldPath },
						model && !("side" in observation) ? diffPosition(model, side, line) : undefined,
					)
				: undefined;
		return {
			comparison,
			pin: observation.comparison,
			path,
			basePath: basePath(side),
			side,
			line,
			quote,
			mode,
			position,
		};
	}
	function evaluate(comment: ReviewAnchor): "match" | "stale" | "unobserved" {
		if (!observation || path !== comment.path || identity !== comparisonIdentity(comment.comparison))
			return "unobserved";
		if (
			(comparison.kind === "gitlab-mr" || comparison.kind === "git-commits") &&
			!sameHistoricalPin(comment.pin, observation.comparison)
		)
			return "stale";
		if (observation.kind === "not_changed") return "stale";
		if (observation.kind === "unavailable") return "unobserved";
		if (basePath(comment.side) !== comment.basePath) return "stale";
		if (observation.kind === "unsupported" && observation.reason === "binary") return "stale";
		if (observation.kind !== "text") return "unobserved";
		const current = quoteAt(comment.side, comment.line);
		if (current === comment.quote) return "match";
		// Git splits on LF. Pierre File also splits lone CR and exposes a final empty
		// row after a newline. A disagreement there is not evidence of an edit.
		if (lines && comment.mode !== "view" && "content" in observation && observation.side === comment.side) {
			if (diverged(comment, observation.content)) return "unobserved";
		}
		if (model && comment.mode === "view") {
			const rows = comment.side === "base" ? model.deletionLines : model.additionLines;
			if (diverged(comment, rows)) return "unobserved";
			if (
				!model.isPartial &&
				!comment.quote &&
				comment.line === rows.length + 1 &&
				(!rows.length || rows.at(-1)?.endsWith("\n"))
			)
				return "unobserved";
		}
		if (current !== undefined) return "stale";
		// View only observes one side; a short diff only observes its hunks.
		const incomplete = "side" in observation ? observation.side !== comment.side : !model || model.isPartial;
		return incomplete ? "unobserved" : "stale";
	}
	return { anchor, evaluate };
}

function firstLoneCR(source: string | string[]) {
	if (typeof source === "string") {
		const offset = source.search(/\r(?!\n)/);
		return offset < 0 ? Infinity : 1 + (source.slice(0, offset).match(/\n/g)?.length ?? 0);
	}
	const index = source.findIndex((row) => /\r(?!\n)/.test(row));
	return index < 0 ? Infinity : index + 1;
}
