import type { AnalysisNode } from "../../workspace-tree/index.ts";

/**
 * Source-read-only emphasis and signal phase. Runs once per applicable guide for each
 * canonical node, attributed as `<namespaced guide id>#annotateNode`. The
 * classification phase completes for every node before this phase starts.
 */
export type TreeAnnotationHook = (context: TreeAnnotationContext) => void | Promise<void>;

/**
 * Per-invocation capabilities of `annotateNode`. Use them only until the hook
 * settles; retain no context, node or source capability afterward.
 */
export interface TreeAnnotationContext {
	/** Namespaced guide identity, independent of the node's side ownership. */
	readonly guide: { readonly id: `codebase:${string}` | "workspace" };
	/**
	 * Current invocation target. Parent/children navigation exposes the whole tree;
	 * trusted hooks may annotate any reachable node and must handle repeated calls.
	 */
	readonly node: AnalysisNode;
	/** Cooperative cancellation for asynchronous work. */
	readonly signal: AbortSignal;
	readonly source: TreeSourceFacts;
}

export type ObservationSide = "base" | "current";
type UnavailableFile = { readonly kind: "unavailable"; readonly reason: "absent" | "non_file" | "synthetic" };
export type FileSizeObservation = UnavailableFile | { readonly kind: "bytes"; readonly bytes: number };
export type FileTextObservation =
	| UnavailableFile
	| { readonly kind: "unavailable"; readonly reason: "binary" | "encoding" }
	| { readonly kind: "unavailable"; readonly reason: "budget_exceeded" }
	| { readonly kind: "unavailable"; readonly reason: "too_large"; readonly limitBytes: number }
	| { readonly kind: "text"; readonly content: string; readonly bytes: number };
export interface FileTextReadOptions {
	/** Raw bytes, capped at 1 MiB by default and at most. */
	readonly maxBytes?: number;
}

/** Run-local observations. Filter by path, kind and statistics before requesting content. */
export interface TreeSourceFacts {
	/** Preview nodes represent plans, not readable file contents. */
	readonly synthetic: boolean;
	byteSize(node: AnalysisNode, side: ObservationSide): Promise<FileSizeObservation>;
	readText(node: AnalysisNode, side: ObservationSide, options?: FileTextReadOptions): Promise<FileTextObservation>;
	/** Byte size of a current regular file in this run, without reading content. */
	currentByteSize(node: AnalysisNode): Promise<number>;
}
