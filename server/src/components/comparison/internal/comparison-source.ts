import type { TreeNode, WorkspaceTree } from "../../workspace-tree/index.ts";
import type { FileDiffResult, FilePatchContext } from "./file-diff-result.ts";

export type ComparisonIdentity = { readonly kind: "live" } | { readonly kind: "pinned"; readonly version: string };

export interface ComparisonSource {
	discover(signal: AbortSignal): Promise<DiscoveredComparison>;
}

export interface DiscoveredComparison {
	readonly identity: ComparisonIdentity;
	materialize(options: {
		readonly signal: AbortSignal;
		readonly characterDeltas?: boolean;
	}): Promise<MaterializedComparison>;
	fileDiff(options: {
		readonly path: string;
		readonly context: FilePatchContext;
		readonly signal: AbortSignal;
	}): Promise<FileDiffResult>;
}

export interface MaterializedComparison {
	readonly tree: WorkspaceTree;
	currentByteSize(node: TreeNode, signal: AbortSignal): Promise<number>;
}
