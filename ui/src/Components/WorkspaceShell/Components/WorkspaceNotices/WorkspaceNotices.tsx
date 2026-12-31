import { Button } from "@mantine/core";
import { useState, useSyncExternalStore } from "react";
import type { ActiveReviewDraft, WorkspaceReviewDrafts } from "../../Lib/ReviewDraftData/ReviewDraftData";
import styles from "./WorkspaceNotices.module.css";

function scopeName(store: ActiveReviewDraft) {
	return store.kind === "local" ? "Local" : `MR ${store.repository} !${store.iid}`;
}

function Notice({
	children,
	label = "Dismiss",
	tone = "warning",
	onDismiss,
}: {
	children: string;
	label?: string;
	tone?: "warning" | "error" | "info";
	onDismiss: () => void;
}) {
	return (
		<div className={styles.card} data-tone={tone}>
			<span role={tone === "error" ? "alert" : "status"}>{children}</span>
			<Button size="compact-xs" variant="subtle" color="dark" aria-label={label} onClick={onDismiss}>
				Dismiss
			</Button>
		</div>
	);
}

export function WorkspaceNotices({
	drafts,
	activeDraft,
	reviewOpen,
	jumpError,
	onDismissJump,
	copyError,
	onDismissCopy,
}: {
	drafts: WorkspaceReviewDrafts;
	activeDraft: ActiveReviewDraft;
	reviewOpen: boolean;
	jumpError: string | undefined;
	onDismissJump: () => void;
	copyError: string;
	onDismissCopy: () => void;
}) {
	const submissions = useSyncExternalStore(drafts.subscribe, drafts.getSubmissions);
	const warnings = useSyncExternalStore(drafts.subscribe, drafts.getWarnings);
	const [hidden, setHidden] = useState(new Map<ActiveReviewDraft, number>());
	const [hiddenSend, setHiddenSend] = useState(new Map<ActiveReviewDraft, number>());
	return (
		<div className={styles.stack}>
			{warnings.map(({ store: scope, warning }) => {
				const { unsaved } = warning;
				const mismatch = warning.kind === "checkout-mismatch";
				if ((!mismatch && scope !== activeDraft && !unsaved) || hidden.get(scope) === warning.occurrence) return null;
				const name = scopeName(scope);
				return (
					<Notice
						key={name}
						label="Dismiss draft warning"
						onDismiss={() => setHidden((previous) => new Map(previous).set(scope, warning.occurrence))}
					>
						{mismatch
							? "The workspace checkout changed. Please reload to resume commenting."
							: unsaved
								? `${name}: Review draft changes are only in memory. If you leave or reload this workspace, you’ll lose them.`
								: `${name}: Could not load the saved review draft. Changes may stay in memory only.`}
					</Notice>
				);
			})}
			{jumpError && (
				<Notice label="Dismiss jump notice" onDismiss={onDismissJump}>
					{`${jumpError} The review still contains the original quote.`}
				</Notice>
			)}
			{copyError && (
				<Notice tone="error" onDismiss={onDismissCopy}>
					{copyError}
				</Notice>
			)}
			{submissions.map(({ store, submission }) => {
				const { status, occurrence, message } = submission;
				if (reviewOpen) return null;
				if (status === "sending" && hiddenSend.get(store) === occurrence) return null;
				const info =
					status === "sending" ||
					status === "accepted" ||
					(status === "submitted" &&
						!submission.fallbackCount &&
						submission.actionStatus !== "failed" &&
						submission.actionStatus !== "uncertain");
				return (
					<Notice
						key={`submission:${scopeName(store)}`}
						label="Dismiss review notice"
						tone={info ? "info" : "warning"}
						onDismiss={() => {
							if (status === "sending") setHiddenSend((previous) => new Map(previous).set(store, occurrence));
							else store.dismissSubmission(occurrence);
						}}
					>
						{store.kind === "local" ? message : `${scopeName(store)}: ${message}`}
					</Notice>
				);
			})}
		</div>
	);
}
