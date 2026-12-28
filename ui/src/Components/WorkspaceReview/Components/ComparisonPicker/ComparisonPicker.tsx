import type { ChunkPlanCatalog, GitLabMrSelection, WorkspaceIdentity } from "@forge/api-contract";
import { Popover } from "@mantine/core";
import { type Ref, useRef, useState } from "react";
import {
	comparisonLabel,
	type Destination,
	issueRoadmap,
	planIdentityLabel,
	workingChanges,
} from "../../Internal/comparisonSelection";
import { useReviewDraft } from "../../Lib/ReviewDraftData/ReviewDraftData";
import styles from "./ComparisonPicker.module.css";
import { OpenCommits } from "./Components/OpenCommits/OpenCommits";
import { OpenMergeRequest } from "./Components/OpenMergeRequest/OpenMergeRequest";
export type ComparisonDialog = "mr" | "commits";

export function ComparisonPicker({
	activeDialog,
	onDialogChange,
	otherDialogOpen,
	reviewTriggerRef,
	onReview,
	selection,
	invalid = false,
	resuming = false,
	catalog,
	failed,
	pending,
	onSelect,
	onRetry,
	address = "",
	initialMrLink = "",
	onOpenMr,
	pinChanged = false,
	workspace,
	workspaceFailed = false,
}: {
	activeDialog: ComparisonDialog | undefined;
	onDialogChange: (kind: ComparisonDialog | undefined) => void;
	otherDialogOpen: boolean;
	reviewTriggerRef: Ref<HTMLButtonElement>;
	onReview: () => void;
	selection: Destination;
	invalid?: boolean;
	resuming?: boolean;
	catalog: ChunkPlanCatalog | undefined;
	failed: boolean;
	pending: boolean;
	onSelect: (selection: Destination) => void;
	onRetry: () => void;
	address?: string | undefined;
	initialMrLink?: string | undefined;
	onOpenMr?: (selection: GitLabMrSelection, link: string) => void;
	pinChanged?: boolean;
	workspace?: WorkspaceIdentity | undefined;
	workspaceFailed?: boolean;
}) {
	const plans = catalog?.entries ?? [];

	const trigger = useRef<HTMLButtonElement>(null);
	const [more, setMore] = useState<{ address: string; expanded: boolean }>();
	const { comments, overallMessage, suspended } = useReviewDraft();
	const disabled = !!activeDialog || otherDialogOpen;
	if (more && (disabled || more.address !== address)) setMore(undefined);
	function dismiss() {
		setMore(undefined);
		trigger.current?.focus({ preventScroll: true });
	}
	function closeDialog() {
		onDialogChange(undefined);
		dismiss();
	}
	function select(value: Destination) {
		dismiss();
		onSelect(value);
	}
	const path = catalog?.defaultPlanPath;
	const stale = failed || catalog?.stale;
	const unavailable = failed
		? "Could not load ChunkPlans."
		: pending || !catalog
			? "Loading ChunkPlans…"
			: catalog.status === "none"
				? "No current issue"
				: catalog.status === "unavailable"
					? "Current issue unavailable"
					: catalog.status === "unlistable"
						? "Current issue cannot be listed"
						: "No ChunkPlans in the current issue";
	const current = invalid || resuming ? undefined : selection.kind;
	const label = invalid ? "Invalid comparison" : selection.kind === "issue" ? "Issue" : comparisonLabel(selection);
	return (
		<>
			<nav aria-label="Workspace views" className={styles.views}>
				<button
					type="button"
					aria-current={current === "issue" ? "page" : undefined}
					onClick={() => onSelect(issueRoadmap)}
				>
					<svg viewBox="0 0 20 20" aria-hidden="true">
						<path d="M5 6v8m5-10h7m-7 6h5m-5 6h7" />
						<circle cx="5" cy="4" r="2" />
						<circle cx="5" cy="16" r="2" />
					</svg>
					Issue
				</button>
				<button
					type="button"
					disabled={!path}
					aria-current={current === "chunk-plan" ? "page" : undefined}
					title={path ? (stale ? `ChunkPlans are stale. ${path}` : path) : unavailable}
					onClick={() => path && onSelect({ kind: "chunk-plan", planPath: path })}
				>
					<svg viewBox="0 0 20 20" aria-hidden="true">
						<path d="M4 2h8l4 4v12H4zM11 2v5h5m-9 4h6m-6 3h4" />
					</svg>
					ChunkPlan{path && stale && <span className={styles.stale}>(stale)</span>}
				</button>
				<button
					type="button"
					aria-current={current === "working-changes" ? "page" : undefined}
					onClick={() => onSelect(workingChanges)}
				>
					<svg viewBox="0 0 20 20" aria-hidden="true">
						<rect x="2" y="2" width="16" height="16" rx="2" />
						<path d="M7 6h6m-6 7h6m-3-3v6" />
					</svg>
					Changes
				</button>
				{/* A delayed Mantine focus return would compete with the next dialog. */}
				<Popover
					opened={!!more}
					disabled={disabled}
					onDismiss={dismiss}
					trapFocus
					returnFocus={false}
					withinPortal
					position="bottom-start"
					shadow="md"
				>
					<Popover.Target>
						<button
							type="button"
							aria-label="More comparisons"
							disabled={otherDialogOpen}
							ref={trigger}
							aria-current={current === "gitlab-mr" || current === "git-commits" ? "page" : undefined}
							onClick={() => setMore(more ? undefined : { address, expanded: false })}
						>
							More <span aria-hidden="true">▾</span>
						</button>
					</Popover.Target>
					<Popover.Dropdown p={6} className={styles.menu} aria-label="More comparisons">
						<button type="button" data-autofocus aria-haspopup="dialog" onClick={() => onDialogChange("mr")}>
							Merge request
						</button>
						<button type="button" aria-haspopup="dialog" onClick={() => onDialogChange("commits")}>
							Commits
						</button>
						<button
							type="button"
							aria-expanded={!!more?.expanded}
							onClick={() => setMore({ address, expanded: !more?.expanded })}
						>
							All ChunkPlans <span aria-hidden="true">{more?.expanded ? "▴" : "▾"}</span>
						</button>
						{more?.expanded && (
							<section aria-label="ChunkPlans in the current issue">
								{catalog?.issue && <div>{catalog.issue.forgeDirectory}</div>}
								{stale && (
									<div className={styles.stale}>
										{failed
											? `Could not load ChunkPlans.${catalog ? " Retained catalog is stale." : ""}`
											: "ChunkPlans are stale."}
									</div>
								)}
								{!failed && !plans.length && <div>{unavailable}</div>}
								{!failed && (catalog?.status === "unavailable" || catalog?.status === "unlistable") && (
									<div>
										Use Refresh workspace to reload local configuration. Retry ChunkPlans only rereads the accepted
										selection.
									</div>
								)}
								{plans.map((plan) => (
									<button
										type="button"
										key={plan.planPath}
										title={plan.planPath}
										aria-label={`Chunk ${plan.chunkNumber}: ${plan.name} · ${plan.planPath}`}
										onClick={() => select({ kind: "chunk-plan", planPath: plan.planPath })}
									>
										{plan.chunkNumber} · {plan.name}
										<small className={styles.path}>{plan.planPath}</small>
									</button>
								))}
								<button type="button" disabled={pending} onClick={onRetry}>
									Retry ChunkPlans
								</button>
							</section>
						)}
					</Popover.Dropdown>
				</Popover>
				{!resuming && current !== "issue" && current !== "working-changes" && (
					<span
						className={styles.identity}
						title={!invalid && selection.kind === "chunk-plan" ? selection.planPath : label}
					>
						{!invalid && selection.kind === "gitlab-mr" ? (
							<>
								<span className={styles.name}>MR {selection.repository}</span> <span>!{selection.iid}</span>
							</>
						) : (
							<span className={styles.name}>
								{!invalid && selection.kind === "chunk-plan" ? planIdentityLabel(selection.planPath) : label}
							</span>
						)}
					</span>
				)}
				{!resuming && (selection.kind === "gitlab-mr" || selection.kind === "git-commits") && (
					<span className={styles.notice} aria-live="polite">
						{pinChanged &&
							(selection.kind === "gitlab-mr" ? (
								<span title="New saved diff">New saved diff</span>
							) : (
								<span title="Refresh found a different commit comparison.">New commit pair</span>
							))}
					</span>
				)}
				<button
					type="button"
					ref={reviewTriggerRef}
					className={styles.review}
					aria-label="Review"
					aria-haspopup="dialog"
					disabled={resuming}
					onClick={onReview}
				>
					Review
					{!suspended &&
						(comments.length > 0 ? (
							<span className={styles.count}>{comments.length}</span>
						) : overallMessage.trim() ? (
							<span aria-hidden="true" className={styles.dot}>
								•
							</span>
						) : null)}
				</button>
			</nav>
			{activeDialog === "mr" && (
				<OpenMergeRequest
					initialLink={initialMrLink}
					onClose={closeDialog}
					onAccept={(next, link) => {
						closeDialog();
						onOpenMr?.(next, link);
					}}
				/>
			)}
			{activeDialog === "commits" && (
				<OpenCommits
					initial={selection.kind === "git-commits" ? selection : undefined}
					identity={workspace}
					identityFailed={workspaceFailed}
					onClose={closeDialog}
					onAccept={(next) => {
						closeDialog();
						onSelect(next);
					}}
				/>
			)}
		</>
	);
}
