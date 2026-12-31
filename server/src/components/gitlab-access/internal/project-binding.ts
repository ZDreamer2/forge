import type { GitProcess } from "../../../lib/git/index.ts";
import {
	OutsideLiveRepositoryScope,
	type RepositoryResolution,
	requireLiveRepositoryRoot,
} from "../../workspace-repositories/index.ts";

export class GitLabOriginError extends Error {}

export function parseGitLabOrigin(value: string): URL {
	const server = URL.parse(value);
	if (server?.protocol !== "https:" || (value !== server.origin && value !== `${server.origin}/`)) {
		throw new GitLabOriginError("GitLab needs an HTTPS origin");
	}
	return server;
}

export function gitLabProjectApiUrl(origin: URL, projectPath: string): string {
	return `${origin.origin}/api/v4/projects/${encodeURIComponent(projectPath)}`;
}

export interface ProjectBinding {
	readonly repositoryPath: string;
	readonly gitRoot: string;
	readonly projectPath: string;
	readonly remote: Readonly<{ url: string; protocol: "ssh" | "https" }>;
}

export interface BindOptions {
	readonly linkProject?: string;
	readonly allowDeclaredAlias?: boolean;
	readonly localOnly?: boolean;
	readonly createError?: (message: string) => Error;
}

const defaultError = (message: string) => new GitLabOriginError(message);

export function isValidGitLabProjectPath(project: string): boolean {
	const parts = project.split("/");
	return (
		parts.length >= 2 &&
		parts.every((part) => /^[a-z0-9_][a-z0-9_.-]*$/i.test(part) && !part.endsWith(".")) &&
		!project.endsWith(".git")
	);
}

export async function bindProject(
	origin: URL,
	root: string,
	repositories: readonly RepositoryResolution[],
	repositoryPath: string,
	git: GitProcess,
	signal: AbortSignal,
	{ linkProject, allowDeclaredAlias = false, localOnly = false, createError = defaultError }: BindOptions = {},
): Promise<ProjectBinding | undefined> {
	const gitOptions = { revisionScope: true, ...(localOnly ? { localOnly: true } : {}) };
	const gitRoot = await requireLiveRepositoryRoot(
		root,
		repositories,
		repositoryPath,
		(cwd, args, options) => git(cwd, args, { ...options, ...gitOptions }),
		signal,
		{ allowDeclaredAlias },
	);
	const options = { signal, ...gitOptions, maxStdoutBytes: 4096 };

	// Read only fetch origins. Git applies checkout-local and inherited insteadOf rules here.
	const origins = await git(gitRoot, ["remote", "get-url", "--all", "origin"], options);
	signal.throwIfAborted();
	if (origins.code === 2) return undefined;
	if (origins.code !== 0) throw createError("The declared GitLab origin could not be checked");
	const result = origins.stdout.toString("utf8");
	if (!result.endsWith("\n") || result.indexOf("\n") !== result.length - 1) {
		if (linkProject && result.split("\n").some((url) => parseOrigin(origin, url)?.projectPath === linkProject)) {
			throw createError("The declared GitLab origin is ambiguous");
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
	if (!projectPath || !isValidGitLabProjectPath(projectPath)) return undefined;
	return { protocol, projectPath } as const;
}
