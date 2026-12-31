import type { GitProcess } from "../../../../../../lib/git/index.ts";
import { isValidGitLabProjectPath, parseGitLabOrigin } from "../../../../../gitlab-access/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import { resolveGitLabRepository } from "../../../gitlab-project.ts";
import type { GitCommitsSelection } from "../../../selection.ts";
import { InvalidComparisonSelectionError, LocalGitComparisonError } from "../../../source-errors.ts";

interface Deps {
	readonly origin: string;
	readonly workspaceRoot: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
}

export type SingleGitCommitSelection = Extract<GitCommitsSelection, { mode: "single" }>;

export function createGitCommitLinkResolver({ origin, workspaceRoot, repositories, git }: Deps) {
	let server: URL;
	try {
		server = parseGitLabOrigin(origin);
	} catch {
		throw new TypeError("GitLab commit link resolution needs an HTTPS origin");
	}
	const prefix = `${server.origin}/`;

	return async function resolveGitCommitLink(
		value: string,
		callerSignal: AbortSignal,
	): Promise<SingleGitCommitSelection> {
		if (/[\0\r\n\s]/.test(value)) {
			throw new InvalidComparisonSelectionError("Expected a GitLab commit link on the configured origin");
		}
		const parsed = URL.parse(value);
		const suffixIndex = value.search(/[?#]/);
		const baseUrl = suffixIndex < 0 ? value : value.slice(0, suffixIndex);
		const match = /^([a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)+)\/-\/commit\/([0-9a-f]{7,64})$/i.exec(
			baseUrl.startsWith(prefix) ? baseUrl.slice(prefix.length) : "",
		);
		const project = match?.[1];
		const rawCommit = match?.[2];
		if (
			!parsed ||
			parsed.origin !== server.origin ||
			!project ||
			!rawCommit ||
			!isValidGitLabProjectPath(project) ||
			baseUrl !== `${prefix}${project}/-/commit/${rawCommit}`
		) {
			throw new InvalidComparisonSelectionError("Expected a GitLab commit link on the configured origin");
		}
		const repository = await resolveGitLabRepository(server, workspaceRoot, repositories, git, project, callerSignal, {
			allowDeclaredAlias: true,
			localOnly: true,
			createError: (message) => new LocalGitComparisonError(message),
		});
		return { kind: "git-commits", repository, mode: "single", commit: rawCommit.toLowerCase() };
	};
}
