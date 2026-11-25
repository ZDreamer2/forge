import { relative, resolve, sep } from "node:path";
import {
	createFilePatch,
	FILE_PATCH_LIMIT,
	GitOutputLimitError,
	type GitProcess,
	preflightRepository,
} from "../../../../../../lib/git/index.ts";
import {
	createScope,
	inside,
	type RepositoryResolution,
	repositoryExclusions,
} from "../../../../../workspace-repositories/index.ts";
import type { WorkspaceTree } from "../../../../../workspace-tree/index.ts";
import type { FileDiffMetadata, FileDiffResult, FilePatchContext, FileSide } from "../../../file-diff-result.ts";
import { SourceForbiddenError } from "../../../source-errors.ts";
import { createCurrentFileValidation } from "./current-file-validation.ts";
import { validateRepositoryIdentity } from "./current-path.ts";
import { materializeChange } from "./pair-statistics.ts";
import type { Descriptor } from "./types.ts";

export interface FileDeps {
	root: string;
	repositories: readonly RepositoryResolution[];
	git: GitProcess;
	descriptors: WeakMap<WorkspaceTree, ReadonlyMap<string, Descriptor>>;
}

export function createFileDiff(deps: FileDeps) {
	const validateCurrent = createCurrentFileValidation(deps);
	return async (
		tree: WorkspaceTree,
		path: string,
		signal?: AbortSignal,
		context: FilePatchContext = 3,
	): Promise<FileDiffResult> => {
		const descriptors = deps.descriptors.get(tree);
		if (!descriptors) throw new Error("Unknown source collection");
		const descriptor = descriptors.get(path);
		if (!descriptor) {
			const repository = [...deps.repositories]
				.sort((a, b) => b.path.length - a.path.length)
				.find((r) => inside(resolve(deps.root, r.path), resolve(deps.root, path)));
			if (repository?.status !== "available") throw new SourceForbiddenError("Path does not participate");
			await validateRepositoryIdentity(deps, repository, signal);
			const participant = resolve(deps.root, repository.path);
			const local = relative(repository.gitRoot, resolve(deps.root, path)).split(sep).join("/");
			if (
				!(await createScope(
					repository.gitRoot,
					deps.root,
					participant,
					repositoryExclusions(deps.root, repository.path, participant, deps.repositories),
				)(local))
			)
				throw new SourceForbiddenError("Path does not participate");
			return { kind: "not_changed" };
		}
		const node = tree.nodes.get(path);
		await validateRepositoryIdentity(deps, descriptor.repository, signal);
		await preflightRepository(deps.git, descriptor.repository.gitRoot, signal);
		await validateCurrent(descriptor, node, signal);
		const c = await materializeChange(deps.git, descriptor.repository.gitRoot, descriptor.change, signal);
		const oldPath = node?.base?.path ?? path;
		const side = (version: "base" | "current", mode: string, sidePath: string): FileSide => {
			const observed = node?.[version];
			const directory = observed?.kind === "directory";
			return {
				path: sidePath,
				kind: directory ? "directory" : mode === "120000" ? "symlink" : "file",
				mode: mode === "000000" && directory ? "040000" : mode,
				present: mode !== "000000" || directory,
				...(observed?.codebase ? { codebase: observed.codebase } : {}),
			};
		};
		const metadata: FileDiffMetadata = {
			path,
			repo: descriptor.repository.path,
			baseline: c.baseline.kind === "commit" ? { kind: "commit", oid: c.baseline.oid } : { kind: "unborn" },
			context,
			changeKind: c.kind,
			...(c.from ? { from: oldPath } : {}),
			base: side("base", c.oldMode, oldPath),
			current: side("current", c.newMode, path),
			statistics: c.statistics,
		};
		const rawLimit = await validateCurrent(descriptor, node, signal);
		if (rawLimit) return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: rawLimit };
		if (c.statistics.binary) return { ...metadata, kind: "unsupported", reason: "binary" };
		try {
			const patch = await createFilePatch(
				deps.git,
				descriptor.repository.gitRoot,
				{
					baselineOid: c.baseline.oid,
					oldPath: c.from ?? c.path,
					newPath: c.path,
					oldMode: c.oldMode,
					newMode: c.newMode,
					comparison: c.comparison,
					context,
					headerOldPath: oldPath,
					headerNewPath: path,
				},
				signal,
			);
			const afterLimit = await validateCurrent(descriptor, node, signal);
			if (afterLimit) return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: afterLimit };
			if (patch.includes(0)) return { ...metadata, kind: "unsupported", reason: "binary" };
			let text: string;
			try {
				text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(patch);
			} catch {
				return { ...metadata, kind: "unsupported", reason: "encoding" };
			}
			return /^@@ /m.test(text) ? { ...metadata, kind: "text", patch: text } : { ...metadata, kind: "metadata_only" };
		} catch (error) {
			if (error instanceof GitOutputLimitError)
				return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_PATCH_LIMIT };
			throw error;
		}
	};
}
