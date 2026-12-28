import type { GitLabMrSelection } from "@forge/api-contract";
import { Button, Group, Modal, TextInput } from "@mantine/core";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { resolveMergeRequest } from "../../../../Lib/ChangeSetData/ChangeSetData";

const invalidLink =
	"Paste the HTTPS link to a merge request on the configured GitLab instance. End the link with the MR number, /diffs or /edit. Remove any query or fragment.";

function isMergeRequestLink(link: string) {
	try {
		const url = new URL(link);
		return (
			url.protocol === "https:" &&
			link === url.origin + url.pathname &&
			/\/-\/merge_requests\/[1-9][0-9]*(?:\/(?:edit|diffs))?\/?$/.test(url.pathname)
		);
	} catch {
		return false;
	}
}

export function OpenMergeRequest({
	initialLink,
	onClose,
	onAccept,
}: {
	initialLink: string;
	onClose: () => void;
	onAccept: (selection: GitLabMrSelection, link: string) => void;
}) {
	const [draft, setDraft] = useState(initialLink);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const request = useRef<AbortController | undefined>(undefined);

	useLayoutEffect(() => () => request.current?.abort(), []);

	function dismiss() {
		request.current?.abort();
		onClose();
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (request.current) return;
		const link = draft.trim();
		if (!isMergeRequestLink(link)) {
			setError(invalidLink);
			return;
		}

		const attempt = new AbortController();
		request.current = attempt;
		setPending(true);
		setError("");
		try {
			const result = await resolveMergeRequest(link, attempt.signal);
			if (attempt.signal.aborted) return;
			if (result.kind === "gitlab-mr") onAccept(result, link);
			else if (result.kind === "invalid") setError(invalidLink);
			else
				setError(
					"This merge request is unavailable. Check that MR review is enabled and its repository is declared, then retry.",
				);
		} catch {
			if (!attempt.signal.aborted) setError("Could not reach the merge request resolver. Try opening the link again.");
		} finally {
			if (!attempt.signal.aborted) {
				request.current = undefined;
				setPending(false);
			}
		}
	}

	return (
		<Modal opened onClose={dismiss} title="Open merge request" size="md" centered returnFocus={false}>
			<form noValidate onSubmit={(event) => void submit(event)}>
				<TextInput
					data-autofocus
					label="GitLab MR link"
					type="url"
					autoComplete="off"
					value={draft}
					readOnly={pending}
					onChange={(event) => {
						setDraft(event.currentTarget.value);
						setError("");
					}}
					error={error ? <span role="alert">{error}</span> : undefined}
					description={pending ? <span role="status">Resolving merge request…</span> : undefined}
				/>
				<Group justify="flex-end" mt="md">
					<Button type="button" variant="default" onClick={dismiss}>
						Cancel
					</Button>
					<Button type="submit" disabled={pending}>
						Open MR
					</Button>
				</Group>
			</form>
		</Modal>
	);
}
