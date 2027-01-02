import type { TreeNode, WorkspaceTree } from "../../workspace-tree/index.ts";
import type {
	ComparisonDiagnostic,
	FileContentResult,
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

interface MaterializeOptions {
	readonly signal: AbortSignal;
	readonly markdownBytes?: boolean;
}

export interface DiscoveredComparison {
	retire?(): Promise<void>;
	materialize(options: MaterializeOptions): Promise<MaterializedComparison>;
	withMaterialized<T>(
		options: MaterializeOptions,
		use: (comparison: ScopedMaterializedComparison) => Promise<T>,
	): Promise<T>;
	fileDiff(options: {
		readonly path: string;
		readonly context: FilePatchContext;
		readonly signal: AbortSignal;
	}): Promise<FileDiffResult>;
	fileContent(options: { readonly path: string; readonly signal: AbortSignal }): Promise<FileContentResult>;
}

export interface MaterializedComparison {
	readonly tree: WorkspaceTree;
	readonly comparison?: SelectedComparisonIdentity;
	readonly diagnostics?: readonly ComparisonDiagnostic[];
	currentByteSize(node: TreeNode, signal: AbortSignal): Promise<number>;
}

export type ObservationSide = "base" | "current";
type UnavailableFile = { readonly kind: "unavailable"; readonly reason: "absent" | "non_file" | "synthetic" };
export type FileSizeObservation = UnavailableFile | { readonly kind: "bytes"; readonly bytes: number };
export type FileTextObservation =
	| UnavailableFile
	| { readonly kind: "unavailable"; readonly reason: "binary" | "encoding"; readonly bytes?: number }
	| { readonly kind: "unavailable"; readonly reason: "too_large"; readonly limitBytes: number }
	| { readonly kind: "text"; readonly content: string; readonly bytes: number };

export interface ScopedMaterializedComparison extends MaterializedComparison {
	readonly synthetic: boolean;
	byteSize(node: TreeNode, side: ObservationSide, signal: AbortSignal): Promise<FileSizeObservation>;
	readText(
		node: TreeNode,
		side: ObservationSide,
		options: { readonly signal: AbortSignal; readonly maxBytes?: number },
	): Promise<FileTextObservation>;
}
