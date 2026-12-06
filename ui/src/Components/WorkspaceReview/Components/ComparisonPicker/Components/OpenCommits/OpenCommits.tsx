import type { GitCommitsSelection, WorkspaceIdentity } from "@forge/api-contract";
import { Button, Group, Modal, NativeSelect, Stack, Text, TextInput } from "@mantine/core";
import { type FormEvent, useId, useState } from "react";
import { isGitRevision } from "../../../../Internal/comparisonSelection";
import styles from "./OpenCommits.module.css";

type Mode = GitCommitsSelection["mode"];
type Field = "commit" | "base" | "head";

export function OpenCommits({
	initial,
	identity,
	identityFailed,
	onClose,
	onAccept,
}: {
	initial: GitCommitsSelection | undefined;
	identity: WorkspaceIdentity | undefined;
	identityFailed: boolean;
	onClose: () => void;
	onAccept: (selection: GitCommitsSelection) => void;
}) {
	const repositories = identity?.repositories.filter(({ status }) => status === "available") ?? [];
	const [choice, setChoice] = useState(initial?.repository);
	const preferred = choice ?? repositories.find(({ path }) => path === ".")?.path ?? repositories[0]?.path;
	const repository = repositories.find(({ path }) => path === preferred)?.path ?? "";
	const modeName = useId();
	const [mode, setMode] = useState<Mode>(initial?.mode ?? "single");
	const [draft, setDraft] = useState({
		commit: initial?.mode === "single" ? initial.commit : "",
		base: initial?.mode === "range" ? initial.base : "",
		head: initial?.mode === "range" ? initial.head : "",
	});
	const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!repository) return;
		const fields: Field[] = mode === "single" ? ["commit"] : ["base", "head"];
		const revisions = { commit: draft.commit.trim(), base: draft.base.trim(), head: draft.head.trim() };
		const invalid = fields.filter((field) => !isGitRevision(revisions[field]));
		setErrors((previous) => {
			const next = { ...previous };
			for (const field of fields) delete next[field];
			for (const field of invalid) {
				next[field] = revisions[field] ? "Enter a single Git revision." : "Enter a Git revision.";
			}
			return next;
		});
		const firstInvalid = invalid[0];
		if (firstInvalid) {
			const input = event.currentTarget.elements.namedItem(firstInvalid);
			if (input instanceof HTMLInputElement) input.focus();
			return;
		}
		const selection = { kind: "git-commits", repository } as const;
		onAccept(
			mode === "single"
				? { ...selection, mode, commit: revisions.commit }
				: { ...selection, mode, base: revisions.base, head: revisions.head },
		);
	}

	function revisionInput(field: Field, label: string) {
		const error = errors[field];
		return (
			<TextInput
				name={field}
				label={label}
				value={draft[field]}
				autoComplete="off"
				spellCheck={false}
				required
				error={error && <span role="alert">{error}</span>}
				onChange={({ currentTarget }) => {
					setDraft({ ...draft, [field]: currentTarget.value });
					setErrors({ ...errors, [field]: undefined });
				}}
			/>
		);
	}

	const repositoryMessage = !identity
		? identityFailed
			? "Could not load repositories. Use Refresh workspace to retry."
			: "Loading repositories…"
		: !repositories.length
			? "No available repositories are declared for this workspace."
			: undefined;

	return (
		<Modal opened onClose={onClose} title="Compare commits" size="md" centered returnFocus={false}>
			<form noValidate onSubmit={submit}>
				<Stack gap="sm">
					<NativeSelect
						data-autofocus={repositories.length > 0 ? true : undefined}
						label="Repository"
						value={repository}
						disabled={!repositories.length}
						onChange={(event) => setChoice(event.currentTarget.value)}
						error={identity && preferred && !repository ? `Repository ${preferred} is unavailable.` : undefined}
					>
						{!repository && (
							<option value="" disabled>
								Choose an available repository
							</option>
						)}
						{repositories.map(({ path }) => (
							<option key={path} value={path}>
								{path}
							</option>
						))}
					</NativeSelect>
					{repositoryMessage && (
						<Text size="sm" role={identityFailed ? "alert" : "status"}>
							{repositoryMessage}
						</Text>
					)}
					<fieldset className={styles.modes}>
						<legend>Comparison mode</legend>
						<div className={styles.options}>
							{(["single", "range"] as const).map((value) => (
								<label key={value} className={styles.option}>
									<input type="radio" name={modeName} checked={mode === value} onChange={() => setMode(value)} />
									<span>{value === "single" ? "Single commit" : "Range"}</span>
								</label>
							))}
						</div>
					</fieldset>
					<Text size="sm" c="dimmed">
						{mode === "single"
							? "Compare the commit with its first parent, or with the empty tree for a root commit."
							: "Compare directly from Base to Head."}
					</Text>
					{mode === "single" ? (
						revisionInput("commit", "Commit")
					) : (
						<>
							{revisionInput("base", "Base")}
							{revisionInput("head", "Head")}
						</>
					)}
					<Text size="sm" c="dimmed">
						Use a commit SHA, ref, or Git revision expression from this repository.
					</Text>
					<Group justify="flex-end">
						<Button type="button" variant="default" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={!repository}>
							Open comparison
						</Button>
					</Group>
				</Stack>
			</form>
		</Modal>
	);
}
