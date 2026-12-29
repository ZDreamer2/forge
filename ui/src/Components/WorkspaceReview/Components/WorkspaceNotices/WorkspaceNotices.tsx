import { Button } from "@mantine/core";
import { useState, useSyncExternalStore } from "react";
import type { ReviewDraftStore } from "../../Lib/ReviewDraftData/ReviewDraftData";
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
	store,
	reviewOpen,
	jumpError,
	onDismissJump,
	copyError,
	onDismissCopy,
}: {
	store: ReviewDraftStore;
	reviewOpen: boolean;
	jumpError: string | undefined;
	onDismissJump: () => void;
	copyError: string;
	onDismissCopy: () => void;
}) {
	const { warning, submission } = useSyncExternalStore(store.subscribe, store.getSnapshot);
	const [hiddenWarning, setHiddenWarning] = useState<typeof warning>();
	const [hiddenSend, setHiddenSend] = useState<number>();
	const { status, occurrence, message } = submission;
	return (
		<div className={styles.stack}>
			{warning && warning !== hiddenWarning && (
				<Notice label="Dismiss draft warning" onDismiss={() => setHiddenWarning(warning)}>
					{warning.kind === "checkout-mismatch"
						? "The workspace checkout changed. Please reload to resume commenting."
						: "Review draft changes are only in memory. If you leave or reload this workspace, you’ll lose them."}
				</Notice>
			)}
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
