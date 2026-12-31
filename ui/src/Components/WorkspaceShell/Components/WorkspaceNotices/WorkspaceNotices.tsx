import { Button } from "@mantine/core";
import { useState, useSyncExternalStore } from "react";
import type { ActiveReviewDraft, WorkspaceReviewDrafts } from "../../Lib/ReviewDraftData/ReviewDraftData";
import styles from "./WorkspaceNotices.module.css";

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
	const store = drafts.local;
	const { submission } = useSyncExternalStore(store.subscribe, store.getSnapshot);
	const warnings = useSyncExternalStore(drafts.subscribe, drafts.getWarnings);
	const [hidden, setHidden] = useState(new Map<ActiveReviewDraft, number>());
	const [hiddenSend, setHiddenSend] = useState<number>();
	const { status, occurrence, message } = submission;
	return (
		<div className={styles.stack}>
			{warnings.map(({ store: scope, warning }) => {
				const { unsaved } = warning;
				const mismatch = warning.kind === "checkout-mismatch";
				if ((!mismatch && scope !== activeDraft && !unsaved) || hidden.get(scope) === warning.occurrence) return null;
				const name = scope.kind === "local" ? "Local" : `MR ${scope.repository} !${scope.iid}`;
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
			{!reviewOpen && status !== "idle" && !(status === "sending" && hiddenSend === occurrence) && (
				<Notice
					label="Dismiss review notice"
					tone={status === "sending" || status === "accepted" ? "info" : "warning"}
					onDismiss={() => (status === "sending" ? setHiddenSend(occurrence) : store.dismissSubmission(occurrence))}
				>
					{message}
				</Notice>
			)}
		</div>
	);
}
