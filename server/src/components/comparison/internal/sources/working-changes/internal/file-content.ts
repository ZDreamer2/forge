import { readlink } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
	FILE_CONTENT_LIMIT,
	GitOutputLimitError,
	type GitProcess,
	preflightRepository,
	readBaselineBlob,
} from "../../../../../../lib/git/index.ts";
import {
	createScope,
	inside,
	type RepositoryResolution,
	repositoryExclusions,
} from "../../../../../workspace-repositories/index.ts";
import type { WorkspaceTree } from "../../../../../workspace-tree/index.ts";
import type { FileContentMetadata, FileContentResult, FileSide } from "../../../file-diff-result.ts";
import { SourceForbiddenError } from "../../../source-errors.ts";
import { decodeTextContent } from "../../../text-content.ts";
import { createCurrentFileValidation } from "./current-file-validation.ts";
import { createCurrentPath, readBoundedRegularFile, validateRepositoryIdentity } from "./current-path.ts";
import { materializeChange } from "./pair-statistics.ts";
import type { Descriptor } from "./types.ts";

export interface FileContentDeps {
	root: string;
	repositories: readonly RepositoryResolution[];
	git: GitProcess;
	descriptors: WeakMap<WorkspaceTree, ReadonlyMap<string, Descriptor>>;
}

export function createFileContent(deps: FileContentDeps) {
	const validateCurrent = createCurrentFileValidation(deps);
	const currentPath = createCurrentPath(deps);
	return async (tree: WorkspaceTree, path: string, signal?: AbortSignal): Promise<FileContentResult> => {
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
		const sideFacts = (version: "base" | "current", mode: string, sidePath: string): FileSide => {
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
		const metadata: FileContentMetadata = {
			path,
			repo: descriptor.repository.path,
			baseline: c.baseline.kind === "commit" ? { kind: "commit", oid: c.baseline.oid } : { kind: "unborn" },
			changeKind: c.kind,
			...(c.from ? { from: oldPath } : {}),
			base: sideFacts("base", c.oldMode, oldPath),
			current: sideFacts("current", c.newMode, path),
			statistics: c.statistics,
		};

		const side: "base" | "current" = c.kind === "deleted" || c.newMode === "000000" ? "base" : "current";
		if (side === "base") {
			if (c.oldMode === "000000" || c.oldMode === "040000" || metadata.base.kind === "directory") {
				return { ...metadata, kind: "unsupported", reason: "non_text" };
			}
			if (c.statistics.binary) return { ...metadata, kind: "unsupported", reason: "binary" };
			let bytes: Buffer;
			try {
				bytes = await readBaselineBlob(
					deps.git,
					descriptor.repository.gitRoot,
					c.baseline.oid,
					c.from ?? c.path,
					c.oldMode,
					FILE_CONTENT_LIMIT,
					signal,
				);
			} catch (error) {
				if (error instanceof GitOutputLimitError) {
					return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_CONTENT_LIMIT };
				}
				throw error;
			}
			const decoded = decodeTextContent(bytes);
			return decoded.kind === "text"
				? { ...metadata, kind: "text", side, content: decoded.content }
				: { ...metadata, ...decoded };
		}

		if (c.newMode === "040000" || metadata.current.kind === "directory") {
			return { ...metadata, kind: "unsupported", reason: "non_text" };
		}
		const rawLimit = await validateCurrent(descriptor, node, signal);
		if (rawLimit) return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_CONTENT_LIMIT };
		if (c.statistics.binary) return { ...metadata, kind: "unsupported", reason: "binary" };

		const { target, stat } = await currentPath(descriptor.repository, path, signal);
		let bytes: Buffer | null;
		if (c.newMode === "120000" && stat.isSymbolicLink()) {
			bytes = Buffer.from(await readlink(target), "utf8");
			if (bytes.length > FILE_CONTENT_LIMIT) bytes = null;
		} else {
			if (!stat.isFile()) throw new Error("Current side changed kind");
			bytes = await readBoundedRegularFile(target, stat, FILE_CONTENT_LIMIT, signal);
		}
		if (bytes === null) {
			return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_CONTENT_LIMIT };
		}
		const decoded = decodeTextContent(bytes);
		return decoded.kind === "text"
			? { ...metadata, kind: "text", side, content: decoded.content }
			: { ...metadata, ...decoded };
	};
}
