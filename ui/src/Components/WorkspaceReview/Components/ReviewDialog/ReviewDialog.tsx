import { Button, Modal } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { activity } from "../../Internal/agentActivity";
import { sameHistoricalPin } from "../../Internal/comparisonSelection";
import { getCachedAnalysis } from "../../Lib/ChangeSetData/ChangeSetData";
import {
	formatReviewMessage,
	groupReviewComments,
	matchesReviewAnchor,
	type ReviewComment,
	type ReviewRecipient,
	reviewCitedPath,
	reviewLocationLabel,
	reviewName,
	reviewSourceLabel,
	useReviewDraft,
} from "../../Lib/ReviewDraftData/ReviewDraftData";
import { useLocalWorkspaceAgents } from "../../Lib/WorkspaceAgentsData/WorkspaceAgentsData";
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
	seenOutcome,
	onClose,
	onJump,
}: {
	workspaceName: string;
	seenOutcome: RefObject<number | undefined>;
	onClose: () => void;
	onJump: (comment: ReviewComment) => void;
}) {
	const { store, comments, overallMessage, suspended, bound, recipient, sending, submission } = useReviewDraft();
	const { observation, pending, failed, stale } = useLocalWorkspaceAgents();
	const local = observation?.status === "available" ? observation : undefined;
	const agents = local?.agents ?? [];
	const selected = agents.find((agent) => recipient?.coreId === local?.coreId && recipient?.address === agent.address);
	const hasContent = comments.length > 0 || !!overallMessage.trim();
	const canChoose = bound && !suspended && !sending && hasContent && !!agents.length;
	const first = agents[0]?.address;
	const coreId = local?.coreId;
	useLayoutEffect(() => {
		if (canChoose && !recipient && first && coreId) store?.setRecipient({ coreId, address: first });
	}, [store, canChoose, recipient, first, coreId]);
	useLayoutEffect(() => {
		seenOutcome.current =
			submission.status === "accepted" || submission.status === "rejected" ? submission.occurrence : undefined;
	}, [seenOutcome, submission]);
	function placeholder() {
		if (!bound) return "Waiting for workspace";
		if (pending) return "Loading agents…";
		if (failed || !local) return "Agent discovery unavailable";
		if (!agents.length) return "No local agents";
		return recipient ? "Recipient unavailable" : "Choose recipient";
	}
	const [rewrite, setRewrite] = useState<{ id: string; recipient: ReviewRecipient }>();
	if (rewrite && (hasContent || recipient)) setRewrite(undefined);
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
	// A hydrated note supersedes its temporary editor permanently, even after removal or acceptance.
	const remainingBlanks = blanks.filter(
		(blank) => !rows.get(blank.id) && !comments.some((live) => matchesReviewAnchor(live, blank)),
	);
	if (remainingBlanks.length !== blanks.length) setBlanks(remainingBlanks);
	if (!suspended) for (const blank of remainingBlanks) rows.set(blank.id, blank);
	const displayed = [...rows.values()].filter((row) => row !== undefined);
	const hasBlank = displayed.length > comments.length;
	const groups = groupReviewComments(displayed);
	const files = new Set(comments.map((comment) => comment.path)).size;

	function edit(comment: ReviewComment, text?: string) {
		if (sending || suspended) return;
		const remaining = blanks.filter((row) => row.id !== comment.id);
		if (text !== undefined && !text.trim()) {
			setOrder(displayed.map((row) => row.id));
			remaining.push({ ...comment, text });
			if (recipient && comments.length === 1 && comments[0]?.id === comment.id && !overallMessage.trim()) {
				setRewrite({ id: comment.id, recipient });
			}
		}
		setBlanks(remaining);
		if (text === undefined) store?.remove(comment.id);
		else store?.upsert({ ...comment, text });
		if (rewrite?.id === comment.id && (text === undefined || text.trim())) {
			if (text && !store?.getSnapshot().recipient) store?.setRecipient(rewrite.recipient);
			setRewrite(undefined);
		}
	}

	function outgoing() {
		return formatReviewMessage({ workspaceName, comments: displayed, overallMessage });
	}
	const incomplete = suspended || !comments.length || hasBlank;
	async function copy() {
		const message = outgoing();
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
							readOnly={sending}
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
												disabled={sending || suspended}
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
											readOnly={sending || suspended}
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
					{suspended && <div>The workspace checkout changed. Please reload to resume commenting.</div>}
					{hasBlank && <div>Fill in or remove empty comments before copying or sending.</div>}
					{currentFeedback && <div>{currentFeedback}</div>}
					{!suspended && recipient && !selected && (
						<div>Recipient unavailable. Choose a local agent or wait for it to return.</div>
					)}
					{selected && stale && <div>Agent activity may be stale. Forge will check the recipient before sending.</div>}
					{submission.status !== "idle" && (
						<div className={styles.outcome}>
							<span>{submission.message}</span>
							{submission.status === "uncertain" && (
								<Button
									size="compact-xs"
									variant="subtle"
									color="dark"
									onClick={() => store?.dismissSubmission(submission.occurrence)}
								>
									Dismiss
								</Button>
							)}
						</div>
					)}
				</div>
				<footer className={styles.footer}>
					<select
						aria-label="Recipient"
						disabled={!canChoose}
						value={selected?.address ?? ""}
						onChange={(event) => {
							if (coreId) store?.setRecipient({ coreId, address: event.currentTarget.value });
						}}
					>
						{!selected && (
							<option disabled value="">
								{placeholder()}
							</option>
						)}
						{agents.map((agent) => {
							const duplicate = agents.some(
								(other) => other !== agent && (other.tabName === agent.tabName || other.tabId === agent.tabId),
							);
							return (
								<option key={agent.address} value={agent.address}>
									{agent.tabName}
									{duplicate ? ` (${agent.address})` : ""}
									{agent.kind && ` · ${agent.kind}`} · {activity[agent.state].label}
								</option>
							);
						})}
					</select>
					<Button size="xs" variant="default" disabled={incomplete} onClick={copy}>
						Copy review
					</Button>
					<Button
						size="xs"
						className={styles.send}
						disabled={incomplete || !canChoose || !selected}
						onClick={() => {
							const message = outgoing();
							if (selected && message) void store?.submit(message, selected.tabName);
						}}
					>
						{sending ? "Sending…" : "Send review"}
					</Button>
				</footer>
			</Modal.Content>
		</Modal.Root>
	);
}
