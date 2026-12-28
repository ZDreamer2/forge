import type { WorkspaceFileContent } from "@forge/api-contract";
import {
	type DiffLineAnnotation,
	type FileDiffMetadata,
	getLineAnnotationName,
	type LineAnnotation,
} from "@pierre/diffs";
import { useMemo, useRef, useState } from "react";
import {
	matchesReviewAnchor,
	type ReviewAnchor,
	type ReviewComment,
	useReviewDraft,
} from "../../../../../Lib/ReviewDraftData/ReviewDraftData";
import { diffQuote, fileLines } from "./lineQuotes";
import type { TextObservation } from "./pierreAdapter";

type Side = ReviewAnchor["side"];
export type CommentSource = Pick<ReviewAnchor, "comparison" | "pin"> &
	(
		| { mode: "view"; observation: Extract<WorkspaceFileContent, { kind: "text" }> }
		| { mode: "split" | "unified"; observation: TextObservation; model: FileDiffMetadata }
	);

function annotation(mode: ReviewAnchor["mode"], side: Side, lineNumber: number): DiffLineAnnotation | LineAnnotation {
	return mode === "view" ? { lineNumber } : { lineNumber, side: side === "base" ? "deletions" : "additions" };
}

export function useFileComments(source: CommentSource) {
	const { store, comments, suspended } = useReviewDraft();
	const enabled = !!store && !suspended;
	const { mode, observation, comparison, pin } = source;
	const contents = source.mode === "view" ? source.observation.content : undefined;
	// memo-reason: splitting a complete source file on every editor keystroke is proportional to file size.
	const lines = useMemo(() => (contents === undefined ? undefined : fileLines(contents)), [contents]);
	// Only blank editors have no persistent counterpart. Keep them mounted even when the last character is erased.
	const [blanks, setBlanks] = useState<ReviewComment[]>([]);
	if (suspended && blanks.length) setBlanks([]);
	const focus = useRef<{ target: "editor" | "gutter"; side: Side; line: number; slot: string } | null>(null);

	function anchor(side: Side, line: number): ReviewAnchor | undefined {
		const quote =
			source.mode === "view"
				? source.observation.side === side
					? lines?.[line - 1]
					: undefined
				: diffQuote(source.model, side, line);
		if (quote === undefined) return;
		const path = observation.path;
		return {
			comparison,
			pin,
			path,
			side,
			line,
			quote,
			mode,
			...(side === "base" && observation.base.path !== path ? { basePath: observation.base.path } : {}),
		};
	}
	const slots = new Map<string, { comment: ReviewComment; coordinate: LineAnnotation | DiffLineAnnotation }>();
	if (enabled)
		for (const comment of [...blanks, ...comments]) {
			if (comment.path !== observation.path) continue;
			const current = anchor(comment.side, comment.line);
			if (!current || !matchesReviewAnchor(comment, current)) continue;
			const coordinate = annotation(mode, comment.side, comment.line);
			const slot = getLineAnnotationName(coordinate);
			// Hydration can supply a saved note for an already open blank. Keep the editor
			// open but use the saved text and ID; the next action retires the blank by anchor.
			slots.set(slot, { comment: slots.has(slot) ? { ...comment, editing: true } : comment, coordinate });
		}
	function open(side: Side, line: number) {
		const current = anchor(side, line);
		if (!enabled || !current) return;
		const slot = getLineAnnotationName(annotation(mode, side, line));
		const existing = slots.get(slot)?.comment;
		focus.current = { target: "editor", side, line, slot };
		if (existing?.text.trim()) store.upsert({ ...existing, editing: true, mode });
		else if (existing) setBlanks([...blanks]);
		else setBlanks([...blanks, { ...current, id: crypto.randomUUID(), text: "", editing: true }]);
	}
	function update(comment: ReviewComment, text: string, editing: boolean) {
		if (!enabled) return;
		const { side, line, id } = comment;
		if (!editing)
			focus.current = { target: "gutter", side, line, slot: getLineAnnotationName(annotation(mode, side, line)) };
		const next = { ...comment, mode, text, editing };
		const rest = blanks.filter((item) => !matchesReviewAnchor(item, comment));
		if (rest.length !== blanks.length || !text.trim()) {
			setBlanks(!text.trim() && editing ? [...rest, next] : rest);
		}
		if (text.trim()) store.upsert(next);
		else if (comment.text.trim()) store.remove(id);
	}
	return { enabled, slots, open, update, focus };
}
