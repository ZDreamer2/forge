import type { CurrentIssueContext } from "@forge/api-contract";
import { Alert, Button, Modal } from "@mantine/core";
import { useId, useRef, useState } from "react";
import { IssueSelectionError, useIssueChoices } from "../../Lib/CurrentIssueData/CurrentIssueData";
import styles from "./CurrentIssue.module.css";

type SelectIssue = (forgeDirectory: string) => Promise<CurrentIssueContext> | undefined;
type Props = {
	context: CurrentIssueContext | undefined;
	failed: boolean;
	saving: boolean;
	reloading: boolean;
	onSelect: SelectIssue;
};

function displayDirectory(directory: string) {
	if (!/^[ "]| $|\s{2}|[^\S ]/u.test(directory)) return directory;
	// Use a quoted path when visual or accessible text would collapse meaningful whitespace.
	return JSON.stringify(directory).replace(
		/\s/gu,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

export function CurrentIssue({ context, failed, saving, reloading, onSelect }: Props) {
	const id = useId();
	const [opening, setOpening] = useState<number | null>(null);
	const opened = opening !== null;
	const invocation = useRef(0);
	const directory = context?.status === "selected" ? context.issue.forgeDirectory : undefined;
	const text =
		directory ??
		(context?.status === "none"
			? "No current issue"
			: failed || context?.status === "unavailable"
				? "Current issue unavailable"
				: "Loading current issue…");
	const retained = context !== undefined && context.status !== "unavailable";
	const stale = retained && (failed || context.stale);
	const unavailable = failed || context?.status === "unavailable";
	const label = directory === undefined ? text : displayDirectory(directory);
	function close() {
		invocation.current++;
		setOpening(null);
	}
	return (
		<>
			<div
				className={styles.root}
				role="status"
				aria-label="Current issue"
				data-warning={unavailable || stale || undefined}
			>
				<button
					className={styles.trigger}
					type="button"
					aria-haspopup="dialog"
					aria-expanded={opened}
					aria-label={`Switch current issue: ${label}`}
					onClick={(event) => {
						event.currentTarget.focus();
						setOpening(++invocation.current);
					}}
				>
					<span
						className={styles.directory}
						data-path={directory !== undefined || undefined}
						title={`${text}${stale ? " · Could not refresh current issue; showing the last accepted selection. Use Refresh to retry." : unavailable ? " · Use Refresh to retry." : ""}`}
					>
						{label}
					</span>
					{stale && <span className={styles.stale}>(stale)</span>}
					<span className={styles.caret} aria-hidden="true">
						▾
					</span>
				</button>
			</div>
			<Modal opened={opened} onClose={close} title="Switch current issue" centered withCloseButton={false}>
				{opened && (
					<IssueChooser
						key={opening}
						opening={`${id}-${opening}`}
						directory={directory}
						saving={saving}
						reloading={reloading}
						onClose={close}
						onSelect={onSelect}
						onAccepted={() => {
							if (opening === invocation.current) close();
						}}
					/>
				)}
			</Modal>
		</>
	);
}

function IssueChooser({
	opening,
	directory,
	saving,
	reloading,
	onClose,
	onSelect,
	onAccepted,
}: {
	opening: string;
	directory: string | undefined;
	saving: boolean;
	reloading: boolean;
	onClose: () => void;
	onSelect: SelectIssue;
	onAccepted: () => void;
}) {
	const choices = useIssueChoices(opening);
	const [attempt, setAttempt] = useState<{ directory: string; error?: IssueSelectionError }>();
	const disabled = reloading || saving;
	async function select(forgeDirectory: string) {
		const operation = onSelect(forgeDirectory);
		if (!operation) return;
		setAttempt({ directory: forgeDirectory });
		try {
			await operation;
			onAccepted();
		} catch (error) {
			setAttempt({
				directory: forgeDirectory,
				error: error instanceof IssueSelectionError ? error : new IssueSelectionError("unconfirmed"),
			});
		}
	}
	const plansDirectory = choices.data?.plansDirectory;
	return (
		<div className={styles.chooser}>
			{plansDirectory && (
				<p className={styles.scope}>
					Issues in <code>{displayDirectory(`${plansDirectory}/`)}</code>
				</p>
			)}
			{choices.isPending ? (
				<p role="status">Loading issue choices…</p>
			) : choices.isError || choices.data.status === "unavailable" ? (
				<p role="status">Issue choices are unavailable.</p>
			) : choices.data.entries.length === 0 ? (
				<p role="status">No issue directories in this plans directory.</p>
			) : (
				<ul className={styles.choices} aria-label="Available issues">
					{choices.data.entries.map(({ forgeDirectory }) => {
						const current = forgeDirectory === directory;
						const label = displayDirectory(forgeDirectory);
						return (
							<li key={forgeDirectory}>
								<Button
									variant="default"
									fullWidth
									justify="space-between"
									classNames={{ root: styles.choice, label: styles.path }}
									aria-label={label}
									aria-current={current || undefined}
									disabled={disabled || current}
									title={forgeDirectory}
									rightSection={current ? <small>Current issue</small> : undefined}
									onClick={() => void select(forgeDirectory)}
								>
									{label}
								</Button>
							</li>
						);
					})}
				</ul>
			)}
			{saving && (
				<p role="status">
					{attempt?.directory ? (
						<>
							Saving <code>{displayDirectory(attempt.directory)}</code>…
						</>
					) : (
						"Saving current issue…"
					)}
				</p>
			)}
			{attempt?.error && (
				<Alert color="red" role="alert">
					{attempt.error.outcome === "rejected" ? "Could not save " : "Could not confirm the save for "}
					<code>{displayDirectory(attempt.directory)}</code>.
					{attempt.error.outcome === "unconfirmed"
						? " Retry or use Refresh workspace to check the saved selection."
						: " The server rejected this directory."}
				</Alert>
			)}
			<div className={styles.actions}>
				<Button type="button" variant="default" data-autofocus onClick={onClose}>
					Cancel
				</Button>
				{attempt?.error && (
					<Button type="button" disabled={disabled} onClick={() => void select(attempt.directory)}>
						Retry
					</Button>
				)}
			</div>
		</div>
	);
}
