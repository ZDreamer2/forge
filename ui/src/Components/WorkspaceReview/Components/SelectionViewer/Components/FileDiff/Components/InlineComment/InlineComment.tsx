import { type ReviewComment, reviewLocationLabel } from "../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import styles from "./InlineComment.module.css";

export function InlineComment({
	comment,
	open,
	update,
}: {
	comment: ReviewComment;
	open: () => void;
	update: (text: string, editing: boolean) => void;
}) {
	const location = `${reviewLocationLabel(comment)}${comment.basePath ? ` · ${comment.basePath}` : ""}`;
	const label = <span>Draft · {location}</span>;
	const done = () => update(comment.text, false);
	if (!comment.editing)
		return (
			<button type="button" data-comment-target="" className={styles.preview} onClick={open}>
				{label} {comment.text}
			</button>
		);
	return (
		<div className={styles.editor}>
			<textarea
				data-comment-target=""
				rows={2}
				placeholder="Add a comment to this review…"
				aria-label={`Comment on ${location}`}
				value={comment.text}
				onChange={(event) => update(event.currentTarget.value, true)}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
						event.preventDefault();
						done();
					}
				}}
			/>
			<div className={styles.actions}>
				{label}
				<button type="button" onClick={() => update("", false)}>
					Remove
				</button>
				<button type="button" onClick={done}>
					Done
				</button>
			</div>
		</div>
	);
}
