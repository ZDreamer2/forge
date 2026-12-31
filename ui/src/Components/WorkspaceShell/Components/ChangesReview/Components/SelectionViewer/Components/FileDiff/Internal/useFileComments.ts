import type { WorkspaceFileContent } from "@forge/api-contract";
import {
	type DiffLineAnnotation,
	type FileDiffMetadata,
	getLineAnnotationName,
	type LineAnnotation,
} from "@pierre/diffs";
import { useRef, useState } from "react";
import {
	matchesReviewAnchor,
	type ReviewAnchor,
	type ReviewComment,
	type ReviewRecipient,
	useReviewDraft,
} from "../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import type { AnchorEvaluation } from "./anchorEvaluation";
import type { TextObservation } from "./pierreAdapter";

type Side = ReviewAnchor["side"];
export type CommentSource = { anchors: AnchorEvaluation } & (
	| { mode: "view"; observation: Extract<WorkspaceFileContent, { kind: "text" }> }
	| { mode: "split" | "unified"; observation: TextObservation; model: FileDiffMetadata }
);

function annotation(mode: ReviewAnchor["mode"], side: Side, lineNumber: number): DiffLineAnnotation | LineAnnotation {
	return mode === "view" ? { lineNumber } : { lineNumber, side: side === "base" ? "deletions" : "additions" };
}

export function useFileComments(source: CommentSource) {
	const { store, comments, overallMessage, recipient, suspended, sending: locked } = useReviewDraft();
	// Changing enabled rebuilds Pierre and loses expanded context. Sending only locks edits.
	const enabled = !!store && !suspended;
	const { mode, anchors } = source;
	// Only blank editors have no persistent counterpart. Keep them mounted even when the last character is erased.
	const [blanks, setBlanks] = useState<ReviewComment[]>([]);
	if ((suspended || locked) && blanks.length) setBlanks([]);
	// Erasing the last note clears the stored recipient. Only that editor can resume the same round.
	const [rewrite, setRewrite] = useState<{ id: string; recipient: ReviewRecipient }>();
	const empty = comments.length === 0 && !overallMessage.trim() && !recipient;
	if (rewrite && (!empty || !blanks.some((item) => item.id === rewrite.id))) setRewrite(undefined);
	const focus = useRef<{ target: "editor" | "gutter"; side: Side; line: number; slot: string } | null>(null);

	const slots = new Map<string, { comment: ReviewComment; coordinate: LineAnnotation | DiffLineAnnotation }>();
	if (enabled)
		for (const comment of [...blanks, ...comments]) {
			if (anchors.evaluate(comment) !== "match") continue;
			const coordinate = annotation(mode, comment.side, comment.line);
			const slot = getLineAnnotationName(coordinate);
			// Hydration can supply a saved note for an already open blank. Keep the editor
			// open but use the saved text and ID; the next action retires the blank by anchor.
			slots.set(slot, { comment: slots.has(slot) ? { ...comment, editing: true } : comment, coordinate });
		}
	function open(side: Side, line: number) {
		const current = anchors.anchor(side, line, mode);
		if (!enabled || locked || !current) return;
		const slot = getLineAnnotationName(annotation(mode, side, line));
		const existing = slots.get(slot)?.comment;
		focus.current = { target: "editor", side, line, slot };
		if (existing?.text.trim()) store.upsert({ ...existing, editing: true, mode });
		else if (existing) setBlanks([...blanks]);
		else setBlanks([...blanks, { ...current, id: crypto.randomUUID(), text: "", editing: true }]);
	}
	function update(comment: ReviewComment, text: string, editing: boolean) {
		if (!enabled || locked) return;
		const { side, line, id } = comment;
		if (!editing)
			focus.current = { target: "gutter", side, line, slot: getLineAnnotationName(annotation(mode, side, line)) };
		const next = { ...comment, mode, text, editing };
		const rest = blanks.filter((item) => !matchesReviewAnchor(item, comment));
		if (rest.length !== blanks.length || !text.trim()) {
			setBlanks(!text.trim() && editing ? [...rest, next] : rest);
		}
		if (text.trim()) {
			store.upsert(next);
			if (empty && rewrite?.id === id && !store.getSnapshot().recipient) store.setRecipient(rewrite.recipient);
		} else if (comment.text.trim()) {
			if (editing && recipient && comments.length === 1 && !overallMessage.trim()) setRewrite({ id, recipient });
			store.remove(id);
		}
	}
	return { enabled, locked, slots, open, update, focus };
}
