import type { GitCommitsSelection, WorkspaceIdentity } from "@forge/api-contract";
import { Button, Group, Modal, NativeSelect, Stack, Text, TextInput } from "@mantine/core";
import { type FormEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { isGitRevision } from "../../../../Internal/comparisonSelection";
import { resolveCommitLink } from "../../../../Lib/ChangeSetData/ChangeSetData";
import styles from "./OpenCommits.module.css";

type Mode = GitCommitsSelection["mode"];
type Field = "commit" | "base" | "head";

const invalidCommitLink = "Paste the HTTPS link to a GitLab commit on this server's configured GitLab instance.";

function isCommitLink(link: string) {
	if (/[\0\r\n\s]/.test(link)) return false;
	try {
		const url = new URL(link);
		const suffixIndex = link.search(/[?#]/);
		const baseUrl = suffixIndex < 0 ? link : link.slice(0, suffixIndex);
		return (
			url.protocol === "https:" &&
			baseUrl === url.origin + url.pathname &&
			/^\/[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)+\/-\/commit\/[0-9a-f]{7,64}$/i.test(url.pathname)
		);
	} catch {
		return false;
	}
}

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
	const [pending, setPending] = useState(false);
	const request = useRef<AbortController | undefined>(undefined);
	const commitInput = useRef<HTMLInputElement>(null);

	useLayoutEffect(() => () => request.current?.abort(), []);

	const trimmedCommit = draft.commit.trim();
	const isLink = mode === "single" && /^https?:\/\//i.test(trimmedCommit);

	function dismiss() {
		request.current?.abort();
		onClose();
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (request.current) return;
		if (isLink) {
			if (!isCommitLink(trimmedCommit)) {
				setErrors((previous) => ({ ...previous, commit: invalidCommitLink }));
				commitInput.current?.focus();
				return;
			}
			const attempt = new AbortController();
			request.current = attempt;
			setPending(true);
			setErrors((previous) => {
				const next = { ...previous };
				delete next.commit;
				return next;
			});
			try {
				const result = await resolveCommitLink(trimmedCommit, attempt.signal);
				if (attempt.signal.aborted) return;
				if (result.kind === "git-commits") {
					onAccept(result);
					return;
				}
				const message =
					result.kind === "invalid"
						? invalidCommitLink
						: "This commit link is unavailable. Check that GitLab origin is configured and its repository is declared, then retry.";
				setErrors((previous) => ({ ...previous, commit: message }));
				commitInput.current?.focus();
			} catch {
				if (!attempt.signal.aborted) {
					setErrors((previous) => ({
						...previous,
						commit: "Could not reach the commit link resolver. Try opening the link again.",
					}));
					commitInput.current?.focus();
				}
			} finally {
				if (!attempt.signal.aborted) {
					request.current = undefined;
					setPending(false);
				}
			}
			return;
		}
		if (!repository) return;
		const fields: Field[] = mode === "single" ? ["commit"] : ["base", "head"];
		const revisions = { commit: trimmedCommit, base: draft.base.trim(), head: draft.head.trim() };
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
				ref={field === "commit" ? commitInput : undefined}
				name={field}
				label={label}
				value={draft[field]}
				readOnly={pending}
				autoComplete="off"
				spellCheck={false}
				required
				error={error && <span role="alert">{error}</span>}
				description={field === "commit" && pending ? <span role="status">Resolving commit link…</span> : undefined}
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
		<Modal opened onClose={dismiss} title="Compare commits" size="md" centered returnFocus={false}>
			<form noValidate onSubmit={(event) => void submit(event)}>
				<Stack gap="sm">
					<NativeSelect
						data-autofocus={repositories.length > 0 ? true : undefined}
						label="Repository"
						value={repository}
						disabled={!repositories.length || isLink || pending}
						description={isLink ? "Repository will be detected from the commit link." : undefined}
						onChange={(event) => setChoice(event.currentTarget.value)}
						error={
							!isLink && identity && preferred && !repository ? `Repository ${preferred} is unavailable.` : undefined
						}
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
					{!isLink && repositoryMessage && (
						<Text size="sm" role={identityFailed ? "alert" : "status"}>
							{repositoryMessage}
						</Text>
					)}
					<fieldset className={styles.modes}>
						<legend>Comparison mode</legend>
						<div className={styles.options}>
							{(["single", "range"] as const).map((value) => (
								<label key={value} className={styles.option}>
									<input
										type="radio"
										name={modeName}
										checked={mode === value}
										disabled={pending}
										onChange={() => setMode(value)}
									/>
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
						{mode === "single"
							? "Use a commit SHA, ref, Git revision expression, or a GitLab commit link."
							: "Use a commit SHA, ref, or Git revision expression from this repository."}
					</Text>
					<Group justify="flex-end">
						<Button type="button" variant="default" onClick={dismiss}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending || (!isLink && !repository)}>
							Open comparison
						</Button>
					</Group>
				</Stack>
			</form>
		</Modal>
	);
}
