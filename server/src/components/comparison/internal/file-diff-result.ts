import type { RootedCodebase } from "../../workspace-config/index.ts";
import type { LineStatistics } from "../../workspace-tree/index.ts";

export type Baseline = { kind: "commit"; oid: string } | { kind: "unborn" };
export type FilePatchContext = 3 | "all";
export interface FileSide {
	path: string;
	kind: "file" | "symlink" | "directory";
	mode: string;
	present: boolean;
	codebase?: RootedCodebase;
}

export interface FileDiffMetadata {
	path: string;
	repo: string;
	baseline: Baseline;
	context: FilePatchContext;
	changeKind: "added" | "modified" | "deleted" | "renamed";
	from?: string;
	base: FileSide;
	current: FileSide;
	statistics: LineStatistics;
}

export type FileDiffResult =
	| { kind: "not_changed" }
	| (FileDiffMetadata &
			(
				| { kind: "text"; patch: string }
				| { kind: "metadata_only" }
				| { kind: "unsupported"; reason: "binary" | "encoding" | "too_large"; limitBytes?: number }
			));
