import { Button, Modal } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { activity } from "../../Internal/agentActivity";
import { comparisonLabel, sameHistoricalPin } from "../../Internal/comparisonSelection";
import { getCachedAnalysis } from "../../Lib/ChangeSetData/ChangeSetData";
import {
	type ActiveReviewDraft,
	formatReviewMessage,
	groupReviewComments,
	matchesReviewAnchor,
	type ReviewComment,
	reviewCitedPath,
	reviewLocationLabel,
	reviewName,
	reviewSourceLabel,
} from "../../Lib/ReviewDraftData/ReviewDraftData";
import { useLocalWorkspaceAgents } from "../../Lib/WorkspaceAgentsData/WorkspaceAgentsData";
import { useActiveFileStale } from "../ChangesReview/ChangesReviewApi";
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

type DialogProps = {
	workspaceName: string;
	seenOutcome: RefObject<{ store: ActiveReviewDraft; occurrence: number } | null>;
	onClose: () => void;
	onJump: (comment: ReviewComment) => void;
};

type MrVersion = number | "loading" | "unavailable";
const actions = [
	["comment", "Comment only"],
	["draft", "Make MR draft"],
	["approve", "Approve"],
] as const;

export function ReviewDialog({
	draft,
	mrVersion,
	...props
}: DialogProps & { draft: ActiveReviewDraft; mrVersion: MrVersion }) {
	if (draft.kind === "local") return <LocalReviewDialog {...props} draft={draft} />;
	return (
		<MrReviewDialog
			key={JSON.stringify([draft.repository, draft.iid])}
			{...props}
			draft={draft}
			mrVersion={mrVersion}
		/>
	);
}

function MrReviewDialog({
	draft,
	mrVersion,
	...props
}: DialogProps & { draft: Extract<ActiveReviewDraft, { kind: "gitlab-mr" }>; mrVersion: MrVersion }) {
	const snapshot = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
	const summary = comparisonLabel({ kind: draft.kind, repository: reviewName(draft.repository), iid: draft.iid });
	const { bound, suspended, sending, submission } = snapshot;
	const name = useId();
	// Approval is consent for one reviewed version, never for a later head.
	const [choice, setChoice] = useState<"comment" | "draft" | number>("comment");
	const action = typeof choice === "number" ? "approve" : choice;
	if (typeof choice === "number" && choice !== mrVersion) setChoice("comment");
	const settled =
		submission.status === "submitted" && submission.actionStatus !== "failed" ? submission.occurrence : null;
	const [observed, setObserved] = useState(settled);
	if (observed !== settled) {
		setObserved(settled);
		if (settled !== null) setChoice("comment");
	}
	const readiness = !bound
		? "Waiting for workspace…"
		: mrVersion === "loading"
			? "Loading MR version…"
			: mrVersion === "unavailable"
				? "MR version unavailable. Refresh to retry."
				: null;
	const locked = suspended || sending;
	const picker = (
		<fieldset aria-label="Review action" className={styles.actions}>
			{actions.map(([value, label]) => (
				<label key={value}>
					<input
						type="radio"
						name={name}
						checked={action === value}
						disabled={locked || (value === "approve" && typeof mrVersion !== "number")}
						onChange={() => {
							if (value !== "approve") setChoice(value);
							else if (typeof mrVersion === "number") setChoice(mrVersion);
						}}
					/>
					{label}
				</label>
			))}
		</fieldset>
	);
	return (
		<ReviewFrame
			{...props}
			draft={draft}
			snapshot={snapshot}
			summary={summary}
			status={!suspended && readiness && <div>{readiness}</div>}
			picker={picker}
			send={({ outgoing, hasBlank, groups }) => (
				<Button
					size="xs"
					className={styles.send}
					disabled={locked || !!readiness || hasBlank || (action === "comment" && !outgoing)}
					onClick={() => {
						if (typeof mrVersion !== "number") return;
						const ids = [...groups.values()].flatMap((group) => group.map((comment) => comment.id));
						void draft.submit(mrVersion, action, ids);
					}}
				>
					{sending ? "Submitting…" : "Submit review"}
				</Button>
			)}
		/>
	);
}

function LocalReviewDialog({
	draft,
	...props
}: DialogProps & { draft: Extract<ActiveReviewDraft, { kind: "local" }> }) {
	const snapshot = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
	const { comments, overallMessage, suspended, bound, recipient, sending } = snapshot;
	const hasLegacy = comments.some((comment) => comment.comparison.kind === "gitlab-mr");
	const { observation, pending, failed, stale } = useLocalWorkspaceAgents();
	const local = observation?.status === "available" ? observation : undefined;
	const agents = local?.agents ?? [];
	const selected = agents.find((agent) => recipient?.coreId === local?.coreId && recipient?.address === agent.address);
	const hasContent = comments.length > 0 || !!overallMessage.trim();
	const canChoose = bound && !suspended && !sending && hasContent && !!agents.length;
	const first = agents[0]?.address;
	const coreId = local?.coreId;
	useLayoutEffect(() => {
		if (canChoose && !recipient && first && coreId) draft.setRecipient({ coreId, address: first });
	}, [draft, canChoose, recipient, first, coreId]);
	function placeholder() {
		if (!bound) return "Waiting for workspace";
		if (pending) return "Loading agents…";
		if (failed || !local) return "Agent discovery unavailable";
		if (!agents.length) return "No local agents";
		return recipient ? "Recipient unavailable" : "Choose recipient";
	}
	const status = (
		<>
			{hasLegacy && (
				<div>Legacy MR comments cannot be sent to Herdr. Copy the review if needed, then remove those comments.</div>
			)}
			{!suspended && recipient && !selected && (
				<div>Recipient unavailable. Choose a local agent or wait for it to return.</div>
			)}
			{selected && stale && <div>Agent activity may be stale. Forge will check the recipient before sending.</div>}
		</>
	);
	const picker = (
		<select
			aria-label="Recipient"
			disabled={!canChoose}
			value={selected?.address ?? ""}
			onChange={(event) => {
				if (coreId) draft.setRecipient({ coreId, address: event.currentTarget.value });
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
	);
	return (
		<ReviewFrame
			{...props}
			draft={draft}
			snapshot={snapshot}
			status={status}
			picker={picker}
			send={({ outgoing }) => (
				<Button
					size="xs"
					className={styles.send}
					disabled={!outgoing || hasLegacy || !canChoose || !selected}
					onClick={() => {
						const message = outgoing?.();
						if (selected && message) void draft.submit(message, selected.tabName);
					}}
				>
					{sending ? "Sending…" : "Send review"}
				</Button>
			)}
		/>
	);
}

function ReviewFrame({
	draft,
	snapshot,
	workspaceName,
	onClose,
	onJump,
	summary = workspaceName,
	seenOutcome,
	status,
	picker,
	send,
}: DialogProps & {
	draft: ActiveReviewDraft;
	snapshot: ReturnType<ActiveReviewDraft["getSnapshot"]>;
	summary?: string;
	status: ReactNode;
	picker: ReactNode;
	send: (review: {
		outgoing: (() => string | null) | undefined;
		hasBlank: boolean;
		groups: ReturnType<typeof groupReviewComments>;
	}) => ReactNode;
}) {
	const { comments, overallMessage, suspended, sending, submission } = snapshot;
	const uncertain =
		submission.status === "uncertain" || (submission.status === "submitted" && submission.actionStatus === "uncertain");
	useLayoutEffect(() => {
		seenOutcome.current =
			submission.status !== "idle" && submission.status !== "sending" && !uncertain
				? { store: draft, occurrence: submission.occurrence }
				: null;
	}, [draft, seenOutcome, submission, uncertain]);
	const mr = draft.kind === "gitlab-mr";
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
		}
		setBlanks(remaining);
		if (text === undefined) draft.remove(comment.id);
		else draft.upsert({ ...comment, text });
	}

	function outgoing() {
		return formatReviewMessage({ workspaceName, comments: displayed, overallMessage, allowOverallOnly: mr });
	}
	const incomplete = suspended || hasBlank || (!comments.length && !(mr && overallMessage.trim()));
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
						{summary && <span title={summary}>{summary}</span>}
						{comments.length} {comments.length === 1 ? "comment" : "comments"} in {files}{" "}
						{files === 1 ? "file" : "files"}
					</div>
					<Modal.CloseButton aria-label="Close review" />
				</Modal.Header>
				<Modal.Body className={styles.body}>
					<label>
						{mr ? "Overall comment" : "Overall instruction"} <span aria-hidden="true">(optional)</span>
						<textarea
							rows={2}
							disabled={suspended}
							readOnly={sending}
							value={overallMessage}
							onChange={(event) => {
								draft.setOverallMessage(event.currentTarget.value);
							}}
						/>
					</label>
					{!displayed.length && !suspended && <p>Use + beside a line number to add a comment.</p>}
					{[...groups].map(([key, group]) => (
						<section className={styles.file} key={key}>
							<div className={styles.source}>{reviewSourceLabel(group[0])}</div>
							<strong className={styles.path}>{reviewName(group[0].path)}</strong>
							{group.map((comment) => {
								const legacy = !mr && comment.comparison.kind === "gitlab-mr";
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
												disabled={legacy || !comment.text.trim()}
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
											readOnly={legacy || sending || suspended}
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
					{hasBlank && <div>Fill in or remove empty comments before copying or {mr ? "submitting" : "sending"}.</div>}
					{currentFeedback && <div>{currentFeedback}</div>}
					{status}
					{submission.status !== "idle" && (
						<div className={styles.outcome}>
							<span>{submission.message}</span>
							{uncertain && (
								<Button
									size="compact-xs"
									variant="subtle"
									color="dark"
									onClick={() => draft.dismissSubmission(submission.occurrence)}
								>
									Dismiss
								</Button>
							)}
						</div>
					)}
				</div>
				<footer className={styles.footer}>
					{picker}
					<Button size="xs" variant="default" disabled={incomplete} onClick={copy}>
						Copy review
					</Button>
					{send({ outgoing: incomplete ? undefined : outgoing, hasBlank, groups })}
				</footer>
			</Modal.Content>
		</Modal.Root>
	);
}
