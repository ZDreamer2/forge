import { FILE_PATCH_LIMIT } from "./file-patch.ts";
import { GitOutputLimitError, type GitProcess, gitFailure } from "./process.ts";

export const FILE_CONTENT_LIMIT = FILE_PATCH_LIMIT;

async function inspectBaselineBlob(
	git: GitProcess,
	root: string,
	baselineOid: string,
	path: string,
	expectedMode: string,
	signal?: AbortSignal,
): Promise<{ readonly oid: string; readonly size: number }> {
	signal?.throwIfAborted();
	const entry = await git(root, ["ls-tree", "-l", "-z", baselineOid, "--", `:(top,literal)${path}`], { signal });
	if (entry.code !== 0) throw gitFailure("baseline entry", entry);
	const match = /^([0-7]{6}) blob ([0-9a-f]{40,64}) +([0-9]+)\t([\s\S]*)\0$/.exec(entry.stdout.toString("utf8"));
	const size = Number(match?.[3]);
	if (!match || match[1] !== expectedMode || match[4] !== path || !Number.isSafeInteger(size) || size < 0)
		throw new Error("Required baseline entry changed");
	return { oid: match[2] as string, size };
}

/** Read a baseline blob's byte size without materializing its payload. */
export async function baselineBlobSize(
	git: GitProcess,
	root: string,
	baselineOid: string,
	path: string,
	expectedMode: string,
	signal?: AbortSignal,
): Promise<number> {
	return (await inspectBaselineBlob(git, root, baselineOid, path, expectedMode, signal)).size;
}

/** Read one baseline blob within the byte limit without touching the index or worktree. */
export async function readBaselineBlob(
	git: GitProcess,
	root: string,
	baselineOid: string,
	path: string,
	expectedMode: string,
	maxBytes = FILE_CONTENT_LIMIT,
	signal?: AbortSignal,
): Promise<Buffer> {
	const { oid, size } = await inspectBaselineBlob(git, root, baselineOid, path, expectedMode, signal);
	if (size > maxBytes) throw new GitOutputLimitError("Baseline blob exceeds limit");
	const result = await git(root, ["cat-file", "blob", oid], { signal, maxStdoutBytes: maxBytes });
	if (result.code !== 0) throw gitFailure("baseline blob", result);
	return result.stdout;
}
