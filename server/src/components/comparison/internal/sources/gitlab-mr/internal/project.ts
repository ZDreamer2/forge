import type { GitProcess } from "../../../../../../lib/git/index.ts";
import {
	bindProject,
	GitLabOriginError,
	isValidGitLabProjectPath,
	unavailableRepository,
} from "../../../../../gitlab-access/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import { resolveGitLabRepository } from "../../../gitlab-project.ts";
import type { ComparisonSelection } from "../../../selection.ts";
import { GitLabMrError, InvalidComparisonSelectionError } from "../../../source-errors.ts";

export async function approvedProject(
	origin: URL,
	root: string,
	repositories: readonly RepositoryResolution[],
	path: string,
	git: GitProcess,
	signal: AbortSignal,
) {
	try {
		const project = await bindProject(origin, root, repositories, path, git, signal);
		if (project) return project;
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof GitLabOriginError) throw new GitLabMrError(error.message);
		if (!unavailableRepository(error)) throw new GitLabMrError("The declared GitLab origin could not be checked");
	}
	throw new GitLabMrError("The declared repository does not have an approved GitLab origin", true);
}

export async function resolveProjectLink(
	origin: URL,
	root: string,
	repositories: readonly RepositoryResolution[],
	git: GitProcess,
	value: string,
	callerSignal: AbortSignal,
): Promise<Extract<ComparisonSelection, { kind: "gitlab-mr" }>> {
	const link = value.replace(/\/(?:(?:edit|diffs)\/?)?$/, "");
	const prefix = `${origin.origin}/`;
	const match = /^([a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)+)\/-\/merge_requests\/([1-9][0-9]*)$/i.exec(
		link.startsWith(prefix) ? link.slice(prefix.length) : "",
	);
	const project = match?.[1];
	const iid = Number(match?.[2]);
	if (
		!project ||
		!isValidGitLabProjectPath(project) ||
		!Number.isSafeInteger(iid) ||
		link !== `${prefix}${project}/-/merge_requests/${iid}`
	) {
		throw new InvalidComparisonSelectionError(
			"Expected a canonical GitLab merge request link on the configured origin",
		);
	}
	const repository = await resolveGitLabRepository(origin, root, repositories, git, project, callerSignal);
	return { kind: "gitlab-mr", repository, iid };
}
