import { createFilePatch, GitOutputLimitError, type GitProcess } from "../../../../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import type { TreeNode } from "../../../../../workspace-tree/index.ts";
import { countCharacterDelta } from "../../../character-delta.ts";
import { createCurrentFileValidation } from "./current-file-validation.ts";
import type { CollectedChange, Descriptor } from "./types.ts";

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
}
export function createCharacterDelta(deps: Deps) {
	const validateCurrent = createCurrentFileValidation(deps);
	return async (
		descriptor: Descriptor & { readonly change: CollectedChange },
		node: TreeNode,
		signal?: AbortSignal,
	): Promise<number | null> => {
		const { change, repository } = descriptor;
		const limit = await validateCurrent(descriptor, node, signal);
		// Nonzero raw blob identities establish equality independently of text classification.
		if (change.kind === "renamed" && change.renameContentChanged === false) return 0;
		if (limit || change.statistics.binary) return null;
		try {
			const patch = await createFilePatch(
				deps.git,
				repository.gitRoot,
				{
					baselineOid: change.baseline.oid,
					oldPath: change.from ?? change.path,
					newPath: change.path,
					oldMode: change.oldMode,
					newMode: change.newMode,
					comparison: change.comparison,
					context: 0,
					headerOldPath: node.base?.path ?? node.path,
					headerNewPath: node.path,
				},
				signal,
			);
			if (await validateCurrent(descriptor, node, signal)) return null;
			return countCharacterDelta(patch);
		} catch (error) {
			if (error instanceof GitOutputLimitError) return null;
			throw error;
		}
	};
}
