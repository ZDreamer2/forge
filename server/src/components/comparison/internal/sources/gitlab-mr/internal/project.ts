import type { GitProcess } from "../../../../../../lib/git/index.ts";
import { type RepositoryResolution, requireLiveRepositoryRoot } from "../../../../../workspace-repositories/index.ts";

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
	const result = decode(origins.stdout);
	if (origins.code !== 0 || !result.endsWith("\n") || result.indexOf("\n") !== result.length - 1) return undefined;
	const url = result.slice(0, -1);
	const parsed = parseOrigin(origin, url);
	if (!parsed) return undefined;
	return { repositoryPath, gitRoot, projectPath: parsed.projectPath, remote: { url, protocol: parsed.protocol } };
}

function decode(bytes: Buffer): string {
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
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
