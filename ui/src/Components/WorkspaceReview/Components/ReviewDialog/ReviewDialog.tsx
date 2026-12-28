import { Button, Modal } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { sameHistoricalPin } from "../../Internal/comparisonSelection";
import { getCachedAnalysis } from "../../Lib/ChangeSetData/ChangeSetData";
import {
	formatReviewMessage,
	groupReviewComments,
	matchesReviewAnchor,
	type ReviewComment,
	reviewCitedPath,
	reviewLocationLabel,
	reviewName,
	reviewSourceLabel,
	useReviewDraft,
} from "../../Lib/ReviewDraftData/ReviewDraftData";
import { useActiveFileStale } from "../SelectionViewer/SelectionViewerApi";
import styles from "./ReviewDialog.module.css";

function useSourceChanged() {
	const queryClient = useQueryClient();
	const evaluate = useActiveFileStale();
	return (comment: ReviewComment) => {
		const analysis = getCachedAnalysis(queryClient, comment.comparison);
		const pin = analysis?.comparison;
		if (analysis && comment.pin && (pin?.kind === "chunk-plan" || !sameHistoricalPin(comment.pin, pin))) return true;
		const active = evaluate(comment);
		if (active === "stale") return true;
		// An active mutable file can be newer than its cached change tree.
		if (!analysis || (active === "match" && !comment.pin)) return false;
		const node = analysis.nodes[comment.path];
		if (!node?.kind || node.statistics?.binary) return true;
		if (comment.side === "current") return node.kind === "deleted";
		return node.kind === "added" || (node.base?.path ?? node.from ?? node.path) !== reviewCitedPath(comment);
	};
}

export function ReviewDialog({
	workspaceName,
	onClose,
	onJump,
}: {
	workspaceName: string;
	onClose: () => void;
	onJump: (comment: ReviewComment) => void;
}) {
	const { store, comments, overallMessage, suspended } = useReviewDraft();
	const sourceChanged = useSourceChanged();
	const attempt = useRef(0);
	const [feedback, setFeedback] = useState<{
		comments: readonly ReviewComment[];
		overallMessage: string;
		workspaceName: string;
		status: string;
	}>();
	const currentFeedback =
		feedback?.comments === comments &&
		feedback.overallMessage === overallMessage &&
		feedback.workspaceName === workspaceName
			? feedback.status
			: "";
	const [blanks, setBlanks] = useState<ReviewComment[]>([]);
	const [order, setOrder] = useState(() => comments.map((comment) => comment.id));
	// The store drops blank edits and appends restored notes. Pin only their presentation order,
	// not the text: a late workspace bind can still supply saved comments while this dialog is open.
	const rows = new Map<string, ReviewComment | undefined>(order.map((id) => [id, undefined]));
	for (const comment of comments) rows.set(comment.id, comment);
	if (!suspended) {
		for (const blank of blanks) {
			if (!rows.get(blank.id) && !comments.some((live) => matchesReviewAnchor(live, blank))) rows.set(blank.id, blank);
		}
	}
	const displayed = [...rows.values()].filter((row) => row !== undefined);
	const hasBlank = displayed.length > comments.length;
	const groups = groupReviewComments(displayed);
	const files = new Set(comments.map((comment) => comment.path)).size;

	function edit(comment: ReviewComment, text?: string) {
		const remaining = blanks.filter((row) => row.id !== comment.id);
		if (text !== undefined && !text.trim()) {
			setOrder(displayed.map((row) => row.id));
			remaining.push({ ...comment, text });
		}
		setBlanks(remaining);
		if (text === undefined) store?.remove(comment.id);
		else store?.upsert({ ...comment, text });
	}

	async function copy() {
		const message = formatReviewMessage({ workspaceName, comments: displayed, overallMessage });
		if (!message || suspended || hasBlank) return;
		const id = ++attempt.current;
		setFeedback(undefined);
		let status: string;
		try {
			await navigator.clipboard.writeText(message);
			status = "Review copied. Draft kept.";
		} catch {
			status = "Clipboard unavailable. Draft kept.";
		}
		if (id === attempt.current) setFeedback({ comments, overallMessage, workspaceName, status });
	}

	return (
		<Modal.Root opened onClose={onClose} returnFocus={false} centered size={680} xOffset={16} yOffset={16} padding={16}>
			<Modal.Overlay />
			<Modal.Content className={styles.content}>
				<Modal.Header className={styles.header}>
					<Modal.Title fw={600}>Review draft</Modal.Title>
					<div className={styles.summary}>
						{workspaceName && <span title={workspaceName}>{workspaceName}</span>}
						{comments.length} {comments.length === 1 ? "comment" : "comments"} in {files}{" "}
						{files === 1 ? "file" : "files"}
					</div>
					<Modal.CloseButton aria-label="Close review" />
				</Modal.Header>
				<Modal.Body className={styles.body}>
					<label>
						Overall instruction <span aria-hidden="true">(optional)</span>
						<textarea
							rows={2}
							disabled={suspended}
							value={overallMessage}
							onChange={(event) => {
								store?.setOverallMessage(event.currentTarget.value);
							}}
						/>
					</label>
					{!displayed.length && !suspended && <p>Use + beside a line number to add a comment.</p>}
					{[...groups].map(([key, group]) => (
						<section className={styles.file} key={key}>
							<div className={styles.source}>{reviewSourceLabel(group[0])}</div>
							<strong className={styles.path}>{reviewName(group[0].path)}</strong>
							{group.map((comment) => {
								const line = reviewLocationLabel(comment);
								const location = `${reviewName(reviewCitedPath(comment))} · ${line}`;
								return (
									<div key={comment.id}>
										{comment.basePath && (
											<div className={styles.rename}>
												{reviewName(comment.basePath)}, renamed to {reviewName(comment.path)}
											</div>
										)}
										<div className={styles.anchor}>
											<button
												type="button"
												className={styles.cite}
												aria-label={`Jump to ${location}`}
												disabled={!comment.text.trim()}
												onClick={() => onJump(comment)}
											>
												{line}
											</button>
											<code title={comment.quote}>{comment.quote.trim() ? comment.quote : "(blank line)"}</code>
											<button
												type="button"
												className={styles.remove}
												aria-label={`Remove comment on ${location}`}
												onClick={() => edit(comment)}
											>
												Remove
											</button>
										</div>
										{sourceChanged(comment) && (
											<div className={styles.stale}>Source changed. The original quotation is kept.</div>
										)}
										<textarea
											rows={2}
											aria-label={`Comment on ${location}`}
											value={comment.text}
											onChange={(event) => edit(comment, event.currentTarget.value)}
										/>
									</div>
								);
							})}
						</section>
					))}
				</Modal.Body>
				<div className={styles.status} role="status">
					{suspended
						? "The workspace checkout changed. Please reload to resume commenting."
						: hasBlank
							? "Fill in or remove empty comments before copying."
							: currentFeedback}
				</div>
				<footer className={styles.footer}>
					<Button size="xs" variant="default" disabled={suspended || !comments.length || hasBlank} onClick={copy}>
						Copy review
					</Button>
				</footer>
			</Modal.Content>
		</Modal.Root>
	);
}
