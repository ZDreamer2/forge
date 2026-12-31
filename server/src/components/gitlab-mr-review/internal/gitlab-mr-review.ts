import type { GitProcess } from "../../../lib/git/index.ts";
import { bindProject, gitLabProjectApiUrl, parseGitLabOrigin } from "../../gitlab-access/index.ts";
import type { RepositoryResolution } from "../../workspace-repositories/index.ts";
import { submitReview } from "./submit-review.ts";
import { type GitLabMrReviewInput, type GitLabMrReviewResult, rejected } from "./types.ts";
import { prepareReview } from "./validation.ts";

interface Deps {
	readonly workspaceRoot: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
	readonly gitLabMr?: { readonly origin: string; readonly token: string } | undefined;
	readonly requestTimeoutMs?: number;
	readonly submissionTimeoutMs?: number;
}

export function createGitLabMrReview({
	workspaceRoot,
	repositories,
	git,
	gitLabMr,
	requestTimeoutMs = 15_000,
	submissionTimeoutMs = 60_000,
}: Deps) {
	const stopping = new AbortController();
	const active = new Set<Promise<unknown>>();
	const publishing = new Set<string>();
	let closing: Promise<void> | undefined;

	// A caller can leave the binding race before Git finishes reaping its process group.
	const trackedGit: GitProcess = async (cwd, args, options) => {
		options?.signal?.throwIfAborted();
		const child = git(cwd, args, options);
		active.add(child);
		try {
			return await child;
		} finally {
			active.delete(child);
		}
	};

	async function run(
		input: GitLabMrReviewInput,
		signal: AbortSignal,
	): Promise<GitLabMrReviewResult | { status: "invalid_input" }> {
		const review = prepareReview(input, workspaceRoot, repositories);
		if (!review) return { status: "invalid_input" };
		if (!gitLabMr) return rejected("not_configured");
		const origin = parseGitLabOrigin(gitLabMr.origin);
		// Live scope checks include non-cancellable filesystem probes. An expired
		// binding can finish locally but must never advance to GitLab requests.
		const cancelled = Promise.withResolvers<undefined>();
		const abort = () => cancelled.resolve(undefined);
		signal.addEventListener("abort", abort, { once: true });
		const probe = bindProject(origin, workspaceRoot, repositories, review.repository, trackedGit, signal, {
			localOnly: true,
		});
		const binding = await Promise.race([probe, cancelled.promise])
			.catch(() => undefined)
			.finally(() => signal.removeEventListener("abort", abort));
		if (signal.aborted) return rejected("gitlab_unavailable");
		if (!binding) return rejected("repository_unavailable");

		// GitLab 19.6 publishes the caller's entire pending queue for this MR.
		const key = `${binding.projectPath.toLowerCase()}!${review.iid}`;
		const publish = review.comments.length > 0 || !!review.overallComment?.trim();
		if (publish && publishing.has(key)) return rejected("submission_in_progress");
		if (publish) publishing.add(key);
		try {
			const url = `${gitLabProjectApiUrl(origin, binding.projectPath)}/merge_requests/${review.iid}`;
			return await submitReview(review, url, gitLabMr.token, signal, requestTimeoutMs);
		} finally {
			if (publish) publishing.delete(key);
		}
	}

	async function submitGitLabMrReview(input: GitLabMrReviewInput, caller: AbortSignal) {
		function checkCancellation() {
			stopping.signal.throwIfAborted();
			if (caller.aborted) throw new DOMException("Request cancelled", "AbortError");
		}
		checkCancellation();
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), submissionTimeoutMs);
		const work = run(input, AbortSignal.any([caller, stopping.signal, deadline.signal]));
		active.add(work);
		try {
			return await work;
		} finally {
			clearTimeout(timer);
			active.delete(work);
			checkCancellation();
		}
	}

	function close() {
		if (!closing) {
			closing = Promise.allSettled(active).then(() => {});
			stopping.abort(new Error("Forge is shutting down"));
		}
		return closing;
	}
	return { submitGitLabMrReview, close };
}
