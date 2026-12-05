import { lstat, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { GitProcess } from "../../../lib/git/index.ts";
import { createScope, inside, repositoryExclusions } from "./boundaries.ts";
import type { RepositoryResolution } from "./types.ts";

export class OutsideLiveRepositoryScope extends Error {}

/** Validate current repository participation; callers still own ancestor and leaf acquisition. */
export async function requireLiveRepositoryScope(
	root: string,
	repositories: readonly RepositoryResolution[],
	target: string,
	signal: AbortSignal,
	{ allowParticipantRoot = false } = {},
): Promise<string> {
	signal.throwIfAborted();
	const { participant, repository } = await liveParticipant(root, repositories, target);
	if (target === participant && !allowParticipantRoot)
		throw new OutsideLiveRepositoryScope("Path does not participate");
	if (participant !== repository.gitRoot && (await participantMarker(participant)))
		throw new OutsideLiveRepositoryScope("Participating repository location changed");
	if (
		target !== participant &&
		!(await createScope(
			repository.gitRoot,
			root,
			participant,
			repositoryExclusions(root, repository.path, participant, repositories),
		)(relative(repository.gitRoot, target).split(sep).join("/")))
	)
		throw new OutsideLiveRepositoryScope("Path does not participate");
	signal.throwIfAborted();
	return repository.path;
}

/** Bind repository-root operations to the startup declaration and Git's live repository identity. */
export async function requireLiveRepositoryRoot(
	root: string,
	repositories: readonly RepositoryResolution[],
	path: string,
	git: GitProcess,
	signal: AbortSignal,
	{ allowDeclaredAlias = false } = {},
): Promise<string> {
	signal.throwIfAborted();
	const { participant, repository } = await liveParticipant(
		root,
		repositories,
		resolve(root, path),
		allowDeclaredAlias,
	);
	if (repository.path !== path) throw new OutsideLiveRepositoryScope("Repository is not declared");
	// A directory inside the outer checkout can contain inert .git scratch metadata.
	// Git's top-level probe distinguishes it from a replacement checkout.
	if (participant !== repository.gitRoot && (await participantMarker(participant))?.isSymbolicLink())
		throw new OutsideLiveRepositoryScope("Repository metadata location changed");
	const live = await git(participant, ["rev-parse", "--show-toplevel"], { signal, maxStdoutBytes: 4096 });
	signal.throwIfAborted();
	if (live.code !== 0) throw new Error("The live Git root could not be checked");
	if (!live.stdout.equals(Buffer.from(`${repository.gitRoot}\n`)))
		throw new OutsideLiveRepositoryScope("Participating repository location changed");
	return repository.gitRoot;
}

async function liveParticipant(
	root: string,
	repositories: readonly RepositoryResolution[],
	target: string,
	allowDeclaredAlias = false,
) {
	if (!inside(root, target)) throw new OutsideLiveRepositoryScope("Path does not participate");
	const repository = [...repositories]
		.sort((a, b) => b.path.length - a.path.length || Number(a.path === ".") - Number(b.path === "."))
		.find((candidate) => inside(resolve(root, candidate.path), target));
	if (repository?.status !== "available") throw new OutsideLiveRepositoryScope("Path does not participate");
	const declared = resolve(root, repository.path);
	// Startup binds a nested declaration to its canonical Git root, including aliases.
	const participant = allowDeclaredAlias && repository.path !== "." ? repository.gitRoot : declared;
	if (
		(await realpath(root)) !== root ||
		(await realpath(declared)) !== participant ||
		(await realpath(repository.gitRoot)) !== repository.gitRoot
	)
		throw new OutsideLiveRepositoryScope("Workspace location changed");
	const marker = await lstat(resolve(repository.gitRoot, ".git"));
	if (marker.isSymbolicLink()) throw new OutsideLiveRepositoryScope("Repository metadata location changed");
	return { repository, participant };
}

async function participantMarker(participant: string) {
	try {
		return await lstat(resolve(participant, ".git"));
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
	}
}
