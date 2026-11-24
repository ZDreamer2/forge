import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { FILE_RAW_LIMIT, type GitProcess } from "../../../../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import type { TreeNode } from "../../../../../workspace-tree/index.ts";
import { createCurrentPath } from "./current-path.ts";
import type { Descriptor } from "./types.ts";

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
}
export function createCurrentFileValidation(deps: Deps) {
	const currentPath = createCurrentPath(deps);
	return async function validateCurrent(descriptor: Descriptor, node: TreeNode | undefined, signal?: AbortSignal) {
		const { change, repository } = descriptor;
		const directory =
			change.newMode === "040000" || (change.newMode === "000000" && node?.current?.kind === "directory");
		// A collector-absent side stays absent even if an ignored physical recreation exists.
		if (change.newMode === "000000" && !directory) return;
		const { target, stat } = await currentPath(repository, node?.path ?? change.path, signal);
		if (directory) {
			if (!stat.isDirectory()) throw new Error("Current directory side changed kind");
			return;
		}
		if (change.newMode === "120000") {
			if (stat.isSymbolicLink()) return;
			const config = await deps.git(repository.gitRoot, ["config", "--bool", "core.symlinks"], { signal });
			if (config.code !== 0 || config.stdout.toString().trim() !== "false" || !stat.isFile())
				throw new Error("Current link side changed kind");
		} else if (!stat.isFile()) throw new Error("Current regular side changed kind");
		const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const actual = await handle.stat();
			if (!actual.isFile() || actual.ino !== stat.ino || actual.dev !== stat.dev)
				throw new Error("Current side changed kind");
			if (actual.size > FILE_RAW_LIMIT) return FILE_RAW_LIMIT;
		} finally {
			await handle.close();
		}
		signal?.throwIfAborted();
	};
}
