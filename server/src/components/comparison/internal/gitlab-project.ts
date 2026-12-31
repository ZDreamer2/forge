import type { GitProcess } from "../../../lib/git/index.ts";
import {
	type BindOptions,
	bindProject,
	GitLabOriginError,
	type ProjectBinding,
	unavailableRepository,
} from "../../gitlab-access/index.ts";
import type { RepositoryResolution } from "../../workspace-repositories/index.ts";
import { GitLabMrError } from "./source-errors.ts";

const defaultError = (message: string) => new GitLabMrError(message);

export async function resolveGitLabRepository(
	origin: URL,
	root: string,
	repositories: readonly RepositoryResolution[],
	git: GitProcess,
	project: string,
	callerSignal: AbortSignal,
	{ allowDeclaredAlias = false, localOnly = false, createError = defaultError }: Omit<BindOptions, "linkProject"> = {},
): Promise<string> {
	const available = repositories.filter(({ status }) => status === "available");
	if (available.length > 64) throw createError("Too many declared repositories to resolve the GitLab link");
	const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(5000)]);
	let repository: string | undefined;
	for (const { path } of available) {
		let binding: ProjectBinding | undefined;
		try {
			binding = await bindProject(origin, root, repositories, path, git, signal, {
				linkProject: project,
				allowDeclaredAlias,
				localOnly,
			});
		} catch (error) {
			callerSignal.throwIfAborted();
			if (error instanceof GitLabOriginError) throw createError(error.message);
			if (unavailableRepository(error) && !signal.aborted) continue;
			throw createError("The declared GitLab origins could not be checked");
		}
		if (binding?.projectPath !== project) continue;
		if (repository !== undefined) throw createError("More than one declared repository matches the GitLab link");
		repository = path;
	}
	callerSignal.throwIfAborted();
	if (signal.aborted) throw createError("The declared GitLab origins could not be checked");
	if (repository === undefined) throw createError("No available declared repository matches the GitLab link");
	return repository;
}
