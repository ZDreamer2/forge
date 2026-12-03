import {
	FILE_PATCH_CAPTURE_LIMIT,
	FILE_PATCH_LIMIT,
	FILE_RAW_LIMIT,
	GitOutputLimitError,
	type RevisionLease,
	type RevisionScope,
	RevisionStoreError,
	remapFilePatch,
} from "../../../../../../lib/git/index.ts";
import type { RootedCodebase } from "../../../../../workspace-config/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import {
	createWorkspaceTree,
	type LineStatistics,
	type TreeContext,
	type TreeEntry,
	type TreeNode,
	type TreeSide,
} from "../../../../../workspace-tree/index.ts";
import { countCharacterDelta } from "../../../character-delta.ts";
import type { ComparisonSource, DiscoveredComparison, MaterializedComparison } from "../../../comparison-source.ts";
import type {
	FileDiffMetadata,
	FileDiffResult,
	FilePatchContext,
	FileSide,
	GitLabMrIdentity,
} from "../../../file-diff-result.ts";
import { GitLabMrError } from "../../../source-errors.ts";
import type { createGitLabMrAcquisition, PinnedGitLabMr } from "./acquisition.ts";
import { changeStatistics, discoverChanges, type HistoricalChange, inventoryStatistics } from "./change-inventory.ts";

interface Deps {
	readonly acquisition: ReturnType<typeof createGitLabMrAcquisition>;
	readonly workspaceRoot: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly codebases: readonly RootedCodebase[];
}

const absentMode = "000000";

function treeEntry(repo: string, change: HistoricalChange): TreeEntry {
	return {
		repo,
		path: change.path,
		kind: change.kind,
		base: change.base ?? (change.baseDirectory ? { kind: "directory" } : undefined),
		current: change.head ?? (change.headDirectory ? { kind: "directory" } : undefined),
		...(change.kind !== "renamed"
			? {}
			: {
					from: change.base?.path,
					renameContentChanged: change.base?.oid !== change.head?.oid,
				}),
	};
}

function fileSide(path: string, side: TreeSide | undefined, mode: string): FileSide {
	return {
		path: side?.path ?? path,
		kind: side?.kind ?? "file",
		mode: side?.kind === "directory" ? "040000" : mode,
		present: side !== undefined,
		...(side?.codebase ? { codebase: side.codebase } : {}),
	};
}

async function patchBytes(scope: RevisionScope, change: HistoricalChange, context: FilePatchContext | 0) {
	const options = {
		format: "patch" as const,
		context: context === "all" ? 2147483647 : context,
		maxStdoutBytes: FILE_PATCH_CAPTURE_LIMIT,
		text: true,
	};
	const oldPath = change.base?.path ?? change.path;
	const oldMode = change.base?.mode ?? absentMode;
	const newMode = change.head?.mode ?? absentMode;
	const bytes = change.blobDiff
		? await scope.diffBlobs({ ...options, base: change.base?.oid, head: change.head?.oid })
		: await scope.diff({ ...options, paths: [change.gitPath], renames: false });
	return remapFilePatch({ oldPath, newPath: change.path, oldMode, newMode }, bytes);
}

async function fileDiff(
	scope: RevisionScope,
	change: HistoricalChange,
	comparison: GitLabMrIdentity,
	treeContext: TreeContext,
	context: FilePatchContext,
): Promise<FileDiffResult> {
	const node = createWorkspaceTree(treeContext).insert(treeEntry(comparison.repository, change));
	const metadata: FileDiffMetadata & { comparison: GitLabMrIdentity } = {
		comparison,
		repo: comparison.repository,
		path: change.path,
		context,
		baseline: { kind: "commit", oid: comparison.base },
		changeKind: change.kind,
		...(node.from === undefined ? {} : { from: node.from }),
		base: fileSide(change.path, node.base, change.base?.mode ?? absentMode),
		current: fileSide(change.path, node.current, change.head?.mode ?? absentMode),
		statistics: await changeStatistics(scope, change),
	};
	if (change.head) {
		const [headBytes] = await scope.blobSizes([change.head.oid]);
		if (headBytes === undefined) throw new Error("Missing pinned blob size");
		if (headBytes > FILE_RAW_LIMIT) {
			return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_RAW_LIMIT };
		}
	}
	if (metadata.statistics.binary) return { ...metadata, kind: "unsupported", reason: "binary" };
	let bytes: Buffer;
	try {
		bytes = await patchBytes(scope, change, context);
	} catch (error) {
		if (error instanceof GitOutputLimitError)
			return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_PATCH_LIMIT };
		throw error;
	}
	if (bytes.includes(0)) return { ...metadata, kind: "unsupported", reason: "binary" };
	let patch: string;
	try {
		patch = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return { ...metadata, kind: "unsupported", reason: "encoding" };
	}
	return /^@@ /m.test(patch) ? { ...metadata, kind: "text", patch } : { ...metadata, kind: "metadata_only" };
}

function eligibleMarkdown(change: HistoricalChange, characterDeltas?: boolean) {
	return characterDeltas && !change.baseDirectory && !change.headDirectory && /\.md$/i.test(change.path);
}

async function headSizes(
	scope: RevisionScope,
	changes: Iterable<HistoricalChange>,
	signal: AbortSignal,
	characterDeltas?: boolean,
) {
	const oids = new Set<string>();
	for (const change of changes) {
		if (change.head && (change.head.kind === "file" || eligibleMarkdown(change, characterDeltas))) {
			oids.add(change.head.oid);
		}
	}
	const sizes = new Map<string, number>();
	const ids = [...oids];
	for (let offset = 0; offset < ids.length; offset += 512) {
		signal.throwIfAborted();
		const batch = ids.slice(offset, offset + 512);
		const observed = await scope.blobSizes(batch);
		batch.forEach((oid, index) => {
			const bytes = observed[index];
			if (bytes === undefined) throw new Error("Missing pinned blob size");
			sizes.set(oid, bytes);
		});
	}
	return sizes;
}

async function characterDelta(
	scope: RevisionScope,
	change: HistoricalChange,
	stats: LineStatistics,
	headSize: number,
): Promise<number | null> {
	if (change.base?.oid === change.head?.oid) return 0;
	if (stats.binary || headSize > FILE_RAW_LIMIT) return null;
	try {
		return countCharacterDelta(await patchBytes(scope, change, 0));
	} catch (error) {
		if (error instanceof GitOutputLimitError) return null;
		throw error;
	}
}

async function materialize(
	scope: RevisionScope,
	changes: Iterable<HistoricalChange>,
	comparison: GitLabMrIdentity,
	treeContext: TreeContext,
	signal: AbortSignal,
	characterDeltas?: boolean,
): Promise<MaterializedComparison> {
	const entries = [...changes];
	const statistics = await inventoryStatistics(scope, entries, signal);
	const sizes = await headSizes(scope, entries, signal, characterDeltas);
	const tree = createWorkspaceTree(treeContext);
	const observations = new Map<TreeNode, number>();
	for (const change of entries) {
		signal.throwIfAborted();
		const stats = statistics.get(change.path);
		if (!stats) throw new Error("Missing pinned change statistics");
		const size = change.head && sizes.get(change.head.oid);
		const delta = eligibleMarkdown(change, characterDeltas)
			? await characterDelta(scope, change, stats, size ?? 0)
			: undefined;
		const node = tree.insert({
			...treeEntry(comparison.repository, change),
			statistics: stats,
			characterDelta: delta,
		});
		if (size !== undefined && node.current?.kind === "file") observations.set(node, size);
	}
	return {
		tree,
		comparison,
		async currentByteSize(node, signal) {
			signal.throwIfAborted();
			const size = observations.get(node);
			if (size === undefined) throw new Error("Node is not a current file in this materialized comparison");
			return size;
		},
	};
}

async function withPinnedScope<T>(
	lease: RevisionLease,
	signal: AbortSignal,
	use: (scope: RevisionScope) => Promise<T>,
): Promise<T> {
	try {
		return await lease.withScope(signal, use);
	} catch (error) {
		if (error instanceof RevisionStoreError) throw new GitLabMrError(error.message);
		if (error instanceof GitOutputLimitError) throw new GitLabMrError("The pinned Git output exceeded its size limit");
		throw error;
	}
}

export function createGitLabMrComparisonFactory({ acquisition, workspaceRoot, repositories, codebases }: Deps) {
	const opened = new WeakMap<
		DiscoveredComparison,
		{ readonly pinned: PinnedGitLabMr; readonly lease: RevisionLease }
	>();
	const treeContext = {
		root: workspaceRoot,
		repositories: repositories.filter((repository) => repository.status === "available"),
		codebases,
	};
	return ({ repositoryPath, iid }: { readonly repositoryPath: string; readonly iid: number }): ComparisonSource => ({
		async discover(signal, previous, invalidatePrevious) {
			const repository = treeContext.repositories.find(({ path }) => path === repositoryPath);
			if (!repository) throw new GitLabMrError("The selected repository is unavailable", true);
			const prior = previous ? opened.get(previous) : undefined;
			const sameSelection =
				prior?.pinned.repositoryPath === repositoryPath && prior.pinned.iid === iid ? prior : undefined;
			const pinned = await acquisition.resolveLatest(
				repositoryPath,
				iid,
				signal,
				sameSelection?.pinned,
				invalidatePrevious,
			);
			const samePin = sameSelection && acquisition.canReuse(sameSelection.pinned, pinned) ? sameSelection : undefined;
			if (previous && samePin?.lease.reusable) {
				await acquisition.revalidate(pinned, signal);
				if (samePin.lease.reusable) return previous;
			}
			// A failed object read means the alternate may have the commits but lack their contents.
			const lease = await acquisition.openRevisions(pinned, signal, {
				useLocalObjects: samePin?.lease.reusable !== false,
			});
			let changes: ReadonlyMap<string, HistoricalChange>;
			try {
				changes = await withPinnedScope(lease, signal, (scope) =>
					discoverChanges(scope, workspaceRoot, repositories, repository, signal),
				);
				signal.throwIfAborted();
			} catch (error) {
				try {
					await lease.retire();
				} catch (cause) {
					if (!(cause instanceof RevisionStoreError)) throw cause;
					throw new GitLabMrError(cause.message);
				}
				throw error;
			}
			const comparison: GitLabMrIdentity = Object.freeze({
				kind: "gitlab-mr",
				repository: repositoryPath,
				iid,
				versionId: pinned.versionId,
				base: pinned.base,
				head: pinned.head,
			});
			const discovery: DiscoveredComparison = {
				retire: () => lease.retire(),
				materialize: ({ signal, characterDeltas }) =>
					withPinnedScope(lease, signal, (scope) =>
						materialize(scope, changes.values(), comparison, treeContext, signal, characterDeltas),
					),
				fileDiff: ({ path, context, signal }) =>
					withPinnedScope(lease, signal, async (scope) => {
						const change = changes.get(path);
						if (!change) return { kind: "not_changed", comparison };
						return fileDiff(scope, change, comparison, treeContext, context);
					}),
			};
			opened.set(discovery, { lease, pinned });
			return discovery;
		},
	});
}
