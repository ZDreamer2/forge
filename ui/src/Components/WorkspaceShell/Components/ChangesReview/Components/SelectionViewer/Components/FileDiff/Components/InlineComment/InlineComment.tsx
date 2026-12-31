import { type ReviewComment, reviewLocationLabel } from "../../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import styles from "./InlineComment.module.css";

export function InlineComment({
	comment,
	locked,
	open,
	update,
}: {
	comment: ReviewComment;
	locked: boolean;
	open: () => void;
	update: (text: string, editing: boolean) => void;
}) {
	const location = `${reviewLocationLabel(comment)}${comment.basePath ? ` · ${comment.basePath}` : ""}`;
	const label = <span>Draft · {location}</span>;
	const done = () => update(comment.text, false);
	// Citation jumps must still be able to focus either target while sending.
	if (!comment.editing)
		return (
			<button
				type="button"
				data-comment-target=""
				className={styles.preview}
				aria-disabled={locked}
				onClick={locked ? undefined : open}
			>
				{label} {comment.text}
			</button>
		);
	return (
		<div className={styles.editor}>
			<textarea
				data-comment-target=""
				readOnly={locked}
				rows={2}
				placeholder="Add a comment to this review…"
				aria-label={`Comment on ${location}`}
				value={comment.text}
				onChange={(event) => update(event.currentTarget.value, true)}
				onKeyDown={(event) => {
					if (locked || event.nativeEvent.isComposing) return;
					if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
						event.preventDefault();
						done();
					}
				}}
			/>
			<div className={styles.actions}>
				{label}
				<button type="button" disabled={locked} onClick={() => update("", false)}>
					Remove
				</button>
				<button type="button" disabled={locked} onClick={done}>
					Done
				</button>
			</div>
		</div>
	);
}
