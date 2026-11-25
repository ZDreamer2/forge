import { lstat, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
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
	if (!inside(root, target)) throw new OutsideLiveRepositoryScope("Path does not participate");
	const repository = [...repositories]
		.sort((a, b) => b.path.length - a.path.length || Number(a.path === ".") - Number(b.path === "."))
		.find((candidate) => inside(resolve(root, candidate.path), target));
	if (repository?.status !== "available") throw new OutsideLiveRepositoryScope("Path does not participate");
	const participant = resolve(root, repository.path);
	if (target === participant && !allowParticipantRoot)
		throw new OutsideLiveRepositoryScope("Path does not participate");
	if (
		(await realpath(root)) !== root ||
		(await realpath(participant)) !== participant ||
		(await realpath(repository.gitRoot)) !== repository.gitRoot
	)
		throw new OutsideLiveRepositoryScope("Workspace location changed");
	const marker = await lstat(resolve(repository.gitRoot, ".git"));
	if (marker.isSymbolicLink()) throw new OutsideLiveRepositoryScope("Repository metadata location changed");
	if (participant !== repository.gitRoot) {
		try {
			await lstat(resolve(participant, ".git"));
			throw new OutsideLiveRepositoryScope("Participating repository location changed");
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
		}
	}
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
