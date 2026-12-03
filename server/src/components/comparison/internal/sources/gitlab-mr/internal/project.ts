import type { GitProcess } from "../../../../../../lib/git/index.ts";
import {
	OutsideLiveRepositoryScope,
	type RepositoryResolution,
	requireLiveRepositoryRoot,
} from "../../../../../workspace-repositories/index.ts";
import type { ComparisonSelection } from "../../../selection.ts";
import { GitLabMrError, InvalidComparisonSelectionError } from "../../../source-errors.ts";

interface ProjectBinding {
	readonly repositoryPath: string;
	readonly gitRoot: string;
	readonly projectPath: string;
	readonly remote: Readonly<{ url: string; protocol: "ssh" | "https" }>;
}

export async function bindProject(
	origin: URL,
	root: string,
	repositories: readonly RepositoryResolution[],
	repositoryPath: string,
	git: GitProcess,
	signal: AbortSignal,
	linkProject?: string,
): Promise<ProjectBinding | undefined> {
	const gitRoot = await requireLiveRepositoryRoot(
		root,
		repositories,
		repositoryPath,
		(cwd, args, options) => git(cwd, args, { ...options, revisionScope: true }),
		signal,
	);
	const options = { signal, revisionScope: true, maxStdoutBytes: 4096 };

	// Read only fetch origins. Git applies checkout-local and inherited insteadOf rules here.
	const origins = await git(gitRoot, ["remote", "get-url", "--all", "origin"], options);
	signal.throwIfAborted();
	if (origins.code === 2) return undefined;
	if (origins.code !== 0) throw new GitLabMrError("The declared GitLab origin could not be checked");
	const result = origins.stdout.toString("utf8");
	if (!result.endsWith("\n") || result.indexOf("\n") !== result.length - 1) {
		if (linkProject && result.split("\n").some((url) => parseOrigin(origin, url)?.projectPath === linkProject)) {
			throw new GitLabMrError("The declared GitLab origin is ambiguous");
		}
		return undefined;
	}
	const url = result.slice(0, -1);
	const parsed = parseOrigin(origin, url);
	if (!parsed) return undefined;
	return { repositoryPath, gitRoot, projectPath: parsed.projectPath, remote: { url, protocol: parsed.protocol } };
}

export function unavailableRepository(error: unknown): boolean {
	return (
		error instanceof OutsideLiveRepositoryScope ||
		(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))
	);
}

export async function resolveProjectLink(
	origin: URL,
	root: string,
	repositories: readonly RepositoryResolution[],
	git: GitProcess,
	value: string,
	callerSignal: AbortSignal,
): Promise<Extract<ComparisonSelection, { kind: "gitlab-mr" }>> {
	const prefix = `${origin.origin}/`;
	const match = /^([a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)+)\/-\/merge_requests\/([1-9][0-9]*)$/i.exec(
		value.startsWith(prefix) ? value.slice(prefix.length) : "",
	);
	const project = match?.[1];
	const iid = Number(match?.[2]);
	if (
		!project ||
		project.split("/").some((part) => part.endsWith(".")) ||
		project.endsWith(".git") ||
		!Number.isSafeInteger(iid) ||
		value !== `${prefix}${project}/-/merge_requests/${iid}`
	) {
		throw new InvalidComparisonSelectionError(
			"Expected a canonical GitLab merge request link on the configured origin",
		);
	}
	const available = repositories.filter(({ status }) => status === "available");
	if (available.length > 64) throw new GitLabMrError("Too many declared repositories to resolve the GitLab link");
	const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(5000)]);
	let repository: string | undefined;
	for (const { path } of available) {
		let binding: ProjectBinding | undefined;
		try {
			binding = await bindProject(origin, root, repositories, path, git, signal, project);
		} catch (error) {
			callerSignal.throwIfAborted();
			if (error instanceof GitLabMrError) throw error;
			if (unavailableRepository(error) && !signal.aborted) continue;
			throw new GitLabMrError("The declared GitLab origins could not be checked");
		}
		if (binding?.projectPath !== project) continue;
		if (repository !== undefined) throw new GitLabMrError("More than one declared repository matches the GitLab link");
		repository = path;
	}
	callerSignal.throwIfAborted();
	if (signal.aborted) throw new GitLabMrError("The declared GitLab origins could not be checked");
	if (repository === undefined) throw new GitLabMrError("No available declared repository matches the GitLab link");
	return { kind: "gitlab-mr", repository, iid };
}

function parseOrigin(origin: URL, value: string) {
	const urlOrigin =
		/^(https|ssh):\/\/(?:([a-z0-9_][a-z0-9_.-]*)@)?([a-z0-9.-]+|\[[a-f0-9:]+\])(?::([0-9]+))?\/([a-z0-9_./-]+)$/i.exec(
			value,
		);
	const scpOrigin = /^(?:[a-z0-9_][a-z0-9_.-]*@)?([a-z0-9.-]+|\[[a-f0-9:]+\]):([a-z0-9_./-]+)$/i.exec(value);
	if (!urlOrigin && !scpOrigin) return undefined;
	const host = urlOrigin?.[3] ?? scpOrigin?.[1];
	const port = urlOrigin?.[4];
	const authority = URL.parse(`https://${host}${port ? `:${port}` : ""}`);
	// Only accept hosts Git can interpret without URL spelling normalization.
	if (!authority || authority.hostname !== origin.hostname || host?.toLowerCase() !== origin.hostname) return undefined;
	const protocol = urlOrigin?.[1]?.toLowerCase() === "https" ? "https" : "ssh";
	if (protocol === "https" && (urlOrigin?.[2] || authority.origin !== origin.origin)) return undefined;
	if (port && Number(port) === 0) return undefined;

	const path = urlOrigin?.[5] ?? scpOrigin?.[2];
	const projectPath = path?.replace(/\.git$/, "");
	const parts = projectPath?.split("/") ?? [];
	if (
		!projectPath ||
		parts.length < 2 ||
		!parts.every((part) => /^[a-z0-9_][a-z0-9_.-]*$/i.test(part) && !part.endsWith(".")) ||
		projectPath.endsWith(".git")
	)
		return undefined;
	return { protocol, projectPath } as const;
}
