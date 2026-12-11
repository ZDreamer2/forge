import {
	FILE_CONTENT_LIMIT,
	FILE_PATCH_CAPTURE_LIMIT,
	FILE_PATCH_LIMIT,
	FILE_RAW_LIMIT,
	GitOutputLimitError,
	type HistoricalRead,
	remapFilePatch,
} from "../../../lib/git/index.ts";
import {
	createWorkspaceTree,
	type LineStatistics,
	type MarkdownBytes,
	type TreeContext,
	type TreeEntry,
	type TreeNode,
	type TreeSide,
} from "../../workspace-tree/index.ts";
import type { DiscoveredComparison, MaterializedComparison } from "./comparison-source.ts";
import type {
	FileContentMetadata,
	FileContentResult,
	FileDiffMetadata,
	FileDiffResult,
	FilePatchContext,
	FileSide,
	HistoricalComparisonIdentity,
} from "./file-diff-result.ts";
import {
	changeStatistics,
	type HistoricalChange,
	HistoricalInventoryError,
	inventoryStatistics,
} from "./historical-inventory.ts";
import { decodeTextContent } from "./text-content.ts";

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

async function patchBytes(scope: HistoricalRead, change: HistoricalChange, context: FilePatchContext | 0) {
	const options = {
		context: context === "all" ? 2147483647 : context,
		maxStdoutBytes: FILE_PATCH_CAPTURE_LIMIT,
		text: true,
	};
	const oldPath = change.base?.path ?? change.path;
	const oldMode = change.base?.mode ?? absentMode;
	const newMode = change.head?.mode ?? absentMode;
	const bytes = change.blobDiff
		? await scope.diffBlobs({ ...options, base: change.base?.oid, head: change.head?.oid })
		: await scope.diff({ ...options, format: "patch", paths: [change.gitPath], renames: false });
	return remapFilePatch({ oldPath, newPath: change.path, oldMode, newMode }, bytes);
}

async function selectedFileDiff(
	scope: HistoricalRead,
	change: HistoricalChange,
	comparison: HistoricalComparisonIdentity,
	treeContext: TreeContext,
	context: FilePatchContext,
): Promise<FileDiffResult> {
	const node = createWorkspaceTree(treeContext).insert(treeEntry(comparison.repository, change));
	const metadata: FileDiffMetadata & { comparison: HistoricalComparisonIdentity } = {
		comparison,
		repo: comparison.repository,
		path: change.path,
		context,
		baseline: comparison.base === null ? { kind: "empty-tree" } : { kind: "commit", oid: comparison.base },
		changeKind: change.kind,
		...(node.from === undefined ? {} : { from: node.from }),
		base: fileSide(change.path, node.base, change.base?.mode ?? absentMode),
		current: fileSide(change.path, node.current, change.head?.mode ?? absentMode),
		statistics: await changeStatistics(scope, change),
	};
	if (change.head) {
		const [headBytes] = await scope.blobSizes([change.head.oid]);
		if (headBytes === undefined) throw new HistoricalInventoryError("The pinned Git blob size is unavailable");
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

async function selectedFileContent(
	scope: HistoricalRead,
	change: HistoricalChange,
	comparison: HistoricalComparisonIdentity,
	treeContext: TreeContext,
): Promise<FileContentResult> {
	const node = createWorkspaceTree(treeContext).insert(treeEntry(comparison.repository, change));
	const metadata: FileContentMetadata & { comparison: HistoricalComparisonIdentity } = {
		comparison,
		repo: comparison.repository,
		path: change.path,
		baseline: comparison.base === null ? { kind: "empty-tree" } : { kind: "commit", oid: comparison.base },
		changeKind: change.kind,
		...(node.from === undefined ? {} : { from: node.from }),
		base: fileSide(change.path, node.base, change.base?.mode ?? absentMode),
		current: fileSide(change.path, node.current, change.head?.mode ?? absentMode),
		statistics: await changeStatistics(scope, change),
	};
	const side: "base" | "current" = change.kind === "deleted" ? "base" : "current";
	const target = side === "base" ? change.base : change.head;
	if (!target) return { ...metadata, kind: "unsupported", reason: "non_text" };
	if (metadata.statistics.binary) return { ...metadata, kind: "unsupported", reason: "binary" };
	const [blobSize] = await scope.blobSizes([target.oid]);
	if (blobSize === undefined) throw new HistoricalInventoryError("The pinned Git blob size is unavailable");
	if (blobSize > FILE_CONTENT_LIMIT) {
		return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_CONTENT_LIMIT };
	}
	let bytes: Buffer;
	try {
		bytes = await scope.blobContent(target.oid, FILE_CONTENT_LIMIT);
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

function eligibleMarkdown(change: HistoricalChange, markdownBytes?: boolean) {
	return Boolean(markdownBytes && !change.baseDirectory && !change.headDirectory && /\.md$/i.test(change.path));
}

async function blobSizesForChanges(
	scope: HistoricalRead,
	changes: Iterable<HistoricalChange>,
	signal: AbortSignal,
	markdownBytes?: boolean,
) {
	const oids = new Set<string>();
	for (const change of changes) {
		const markdown = eligibleMarkdown(change, markdownBytes);
		if (change.head && (change.head.kind === "file" || markdown)) oids.add(change.head.oid);
		if (change.base && markdown) oids.add(change.base.oid);
	}
	const sizes = new Map<string, number>();
	const ids = [...oids];
	for (let offset = 0; offset < ids.length; offset += 512) {
		signal.throwIfAborted();
		const batch = ids.slice(offset, offset + 512);
		const observed = await scope.blobSizes(batch);
		batch.forEach((oid, index) => {
			const bytes = observed[index];
			if (bytes === undefined) throw new HistoricalInventoryError("The pinned Git blob size is unavailable");
			sizes.set(oid, bytes);
		});
	}
	return sizes;
}

function markdownBytesFor(
	change: HistoricalChange,
	stats: LineStatistics,
	sizes: ReadonlyMap<string, number>,
): MarkdownBytes | null {
	if (stats.binary) return null;
	const base = change.base ? sizes.get(change.base.oid) : null;
	const current = change.head ? sizes.get(change.head.oid) : null;
	if (base === undefined || current === undefined) return null;
	if ((base !== null && base > FILE_RAW_LIMIT) || (current !== null && current > FILE_RAW_LIMIT)) return null;
	if (base === null && current === null) return null;
	return { base, current };
}

async function materialize(
	scope: HistoricalRead,
	changes: Iterable<HistoricalChange>,
	comparison: HistoricalComparisonIdentity,
	treeContext: TreeContext,
	signal: AbortSignal,
	markdownBytes?: boolean,
): Promise<MaterializedComparison> {
	const entries = [...changes];
	const statistics = await inventoryStatistics(scope, entries, signal);
	const sizes = await blobSizesForChanges(scope, entries, signal, markdownBytes);
	const tree = createWorkspaceTree(treeContext);
	const observations = new Map<TreeNode, number>();
	for (const change of entries) {
		signal.throwIfAborted();
		const stats = statistics.get(change.path);
		if (!stats) throw new Error("Missing pinned change statistics");
		const size = change.head && sizes.get(change.head.oid);
		const node = tree.insert({
			...treeEntry(comparison.repository, change),
			statistics: stats,
			...(eligibleMarkdown(change, markdownBytes) ? { markdownBytes: markdownBytesFor(change, stats, sizes) } : {}),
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

export function createHistoricalComparison(
	changes: ReadonlyMap<string, HistoricalChange>,
	comparison: HistoricalComparisonIdentity,
	treeContext: TreeContext,
	withinScope: <T>(signal: AbortSignal, use: (scope: HistoricalRead) => Promise<T>) => Promise<T>,
): Pick<DiscoveredComparison, "materialize" | "fileDiff" | "fileContent"> {
	return {
		materialize: ({ signal, markdownBytes }) =>
			withinScope(signal, (scope) =>
				materialize(scope, changes.values(), comparison, treeContext, signal, markdownBytes),
			),
		fileDiff: ({ path, context, signal }) =>
			withinScope(signal, async (scope) => {
				const change = changes.get(path);
				if (!change) return { kind: "not_changed", comparison };
				return selectedFileDiff(scope, change, comparison, treeContext, context);
			}),
		fileContent: ({ path, signal }) =>
			withinScope(signal, async (scope) => {
				const change = changes.get(path);
				if (!change) return { kind: "not_changed", comparison };
				return selectedFileContent(scope, change, comparison, treeContext);
			}),
	};
}
