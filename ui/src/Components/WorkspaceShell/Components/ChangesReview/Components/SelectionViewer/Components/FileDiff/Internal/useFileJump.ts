import type { WorkspaceFileDiff } from "@forge/api-contract";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReviewComment } from "../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import type { AnchorEvaluation, FileObservation } from "./anchorEvaluation";
import type { TextObservation } from "./pierreAdapter";
import type { ContextPresentation } from "./useDiffPresentation";

type Mode = ReviewComment["mode"];
export type JumpRequest = { comment: ReviewComment; occurrence: number };
export type Jump = JumpRequest & {
	resolve: (reason?: string) => void;
	fallback: (observation: Extract<WorkspaceFileDiff, { kind: "text" | "metadata_only" }>) => void;
};

export function useFileJump(
	request: JumpRequest | undefined,
	onResolved: ((occurrence: number, error?: string) => void) | undefined,
	markdown: boolean,
	preferences: {
		mode: Mode;
		setMode: (mode: Mode) => void;
		markdownMode: "raw" | "rendered";
		setMarkdownMode: (mode: "raw") => void;
	},
) {
	const [applied, setApplied] = useState<{ occurrence: number; mode: Mode }>();
	const resolved = useRef<number | undefined>(undefined);
	const { mode, setMode, markdownMode, setMarkdownMode } = preferences;
	const restoring = request && applied?.occurrence !== request.occurrence;
	function restore(occurrence: number, target: Mode) {
		setApplied({ occurrence, mode: target });
		if (target !== mode) setMode(target);
		if (target === "view" && markdown && markdownMode !== "raw") setMarkdownMode("raw");
	}
	function resolve(reason?: string) {
		if (!request || resolved.current === request.occurrence) return;
		resolved.current = request.occurrence;
		onResolved?.(request.occurrence, reason && `Could not jump to the original line. ${reason}`);
	}
	const interrupted = applied?.mode !== mode || (mode === "view" && markdown && markdownMode !== "raw");
	useLayoutEffect(() => {
		if (!request) return;
		if (restoring) restore(request.occurrence, request.comment.mode);
		else if (interrupted) resolve("The reading mode changed.");
	});
	// Never mount the wrong query. Within the same reader keep its observation,
	// renderer and expanded context alive while changing the presentation.
	const crossing = restoring && (mode === "view") !== (request.comment.mode === "view");
	const jump: Jump | undefined =
		request && !restoring && !interrupted
			? {
					...request,
					resolve,
					fallback(observation) {
						const side = observation.current.present ? "current" : "base";
						if (mode !== "view" && observation[side].present && request.comment.side === side)
							restore(request.occurrence, "view");
						else resolve("This side is unavailable in View.");
					},
				}
			: undefined;
	return { crossing, jump };
}

export function useTextJump(
	jump: Jump | undefined,
	query: { isFetching: boolean; isError: boolean; isSuccess: boolean },
	observation: FileObservation | undefined,
) {
	const settled = !query.isFetching && (query.isSuccess || query.isError);
	useEffect(() => {
		if (!jump || !settled) return;
		if (query.isError) jump.resolve("The file could not be loaded.");
		else if (!observation) jump.resolve("The file revision no longer matches.");
		else if (observation.kind === "metadata_only") jump.fallback(observation);
		else if (observation.kind !== "text") jump.resolve("The original text is unavailable.");
	});
	return settled && query.isSuccess && observation?.kind === "text" ? jump : undefined;
}

// TextDiff is keyed by the short observation. A prior manual expansion failure
// does not spend this occurrence's one attempt, but a failed jump cannot loop.
export function useDiffJump(
	jump: Jump | undefined,
	anchors: AnchorEvaluation,
	observation: TextObservation,
	context: ContextPresentation | undefined,
	pending: boolean,
	loadComplete: () => Promise<unknown>,
) {
	const attempted = useRef<number | undefined>(undefined);
	const [finished, setFinished] = useState<number>();
	const verdict = jump && anchors.evaluate(jump.comment);
	useEffect(() => {
		if (!jump) return;
		if (!context || context.kind === "changed") return jump.fallback(observation);
		if (verdict === "stale") return jump.resolve("The source no longer matches the quoted line.");
		if (verdict === "match") return;
		if (context.kind === "none") return jump.fallback(observation);
		if (pending) return;
		if (finished === jump.occurrence) return jump.fallback(observation);
		if (attempted.current === jump.occurrence) return;
		attempted.current = jump.occurrence;
		void loadComplete().then(() => setFinished(jump.occurrence));
	});
	return context?.kind !== "changed" && verdict === "match" ? jump : undefined;
}
