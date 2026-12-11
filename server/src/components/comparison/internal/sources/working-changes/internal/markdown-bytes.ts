import { constants } from "node:fs";
import { open, readlink } from "node:fs/promises";
import { baselineBlobSize, FILE_RAW_LIMIT, type GitProcess } from "../../../../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import type { MarkdownBytes, TreeNode } from "../../../../../workspace-tree/index.ts";
import { createCurrentPath } from "./current-path.ts";
import type { CollectedChange, Descriptor } from "./types.ts";

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
}

export function createMarkdownBytes(deps: Deps) {
	const currentPath = createCurrentPath(deps);
	return async (
		descriptor: Descriptor & { readonly change: CollectedChange },
		node: TreeNode,
		signal?: AbortSignal,
	): Promise<MarkdownBytes | null> => {
		const { change, repository } = descriptor;
		if (change.statistics.binary) return null;

		let base: number | null = null;
		if (change.oldMode !== "000000") {
			base = await baselineBlobSize(
				deps.git,
				repository.gitRoot,
				change.baseline.oid,
				change.from ?? change.path,
				change.oldMode,
				signal,
			);
			if (base > FILE_RAW_LIMIT) return null;
		}

		let current: number | null = null;
		if (change.newMode !== "000000") {
			const { target, stat } = await currentPath(repository, node.path, signal);
			if (change.newMode === "120000") {
				if (stat.isSymbolicLink()) {
					current = Buffer.byteLength(await readlink(target), "utf8");
				} else {
					const config = await deps.git(repository.gitRoot, ["config", "--bool", "core.symlinks"], { signal });
					if (config.code !== 0 || config.stdout.toString().trim() !== "false" || !stat.isFile())
						throw new Error("Current link side changed kind");
					current = await regularFileSize(target, stat);
				}
			} else {
				if (!stat.isFile()) throw new Error("Current regular side changed kind");
				current = await regularFileSize(target, stat);
			}
			signal?.throwIfAborted();
			if (current > FILE_RAW_LIMIT) return null;
		}

		if (base === null && current === null) return null;
		return { base, current };
	};
}

async function regularFileSize(target: string, expected: { readonly ino: number; readonly dev: number }) {
	const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const actual = await handle.stat();
		if (!actual.isFile() || actual.ino !== expected.ino || actual.dev !== expected.dev)
			throw new Error("Current side changed kind");
		return actual.size;
	} finally {
		await handle.close();
	}
}
