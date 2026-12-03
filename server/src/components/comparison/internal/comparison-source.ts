import type { TreeNode, WorkspaceTree } from "../../workspace-tree/index.ts";
import type {
	ComparisonDiagnostic,
	FileDiffResult,
	FilePatchContext,
	SelectedComparisonIdentity,
} from "./file-diff-result.ts";

export interface ComparisonSource {
	discover(
		signal: AbortSignal,
		previous?: DiscoveredComparison,
		invalidatePrevious?: () => void,
	): Promise<DiscoveredComparison>;
}

export interface DiscoveredComparison {
	retire?(): Promise<void>;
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
	readonly comparison?: SelectedComparisonIdentity;
	readonly diagnostics?: readonly ComparisonDiagnostic[];
	currentByteSize(node: TreeNode, signal: AbortSignal): Promise<number>;
}
