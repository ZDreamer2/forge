import type { RootedCodebase } from "../../workspace-config/index.ts";
import type { LineStatistics } from "../../workspace-tree/index.ts";

export interface ChunkPlanIdentity {
	readonly kind: "chunk-plan";
	readonly planPath: string;
	readonly synthetic: true;
}
export interface GitLabMrIdentity {
	readonly kind: "gitlab-mr";
	readonly repository: string;
	readonly iid: number;
	readonly versionId: number;
	readonly mergeResult?: true;
	readonly base: string;
	readonly head: string;
}
export interface GitCommitsIdentity {
	readonly kind: "git-commits";
	readonly repository: string;
	readonly base: string | null;
	readonly head: string;
}
export type HistoricalComparisonIdentity = GitLabMrIdentity | GitCommitsIdentity;
export type SelectedComparisonIdentity = ChunkPlanIdentity | HistoricalComparisonIdentity;
export type ComparisonDiagnostic = ({ readonly path: string } | { readonly entry: number }) & {
	readonly action: "CREATE" | "UPDATE" | "DELETE";
	readonly code: string;
	readonly message: string;
};
export type Baseline =
	| { kind: "commit"; oid: string }
	| { kind: "empty-tree" }
	| { kind: "unborn" }
	| { kind: "synthetic"; planPath: string };
export type FilePatchContext = 3 | "all";
export interface FileSide {
	path: string;
	kind: "file" | "symlink" | "directory";
	mode?: string;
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

export type FileContentMetadata = Omit<FileDiffMetadata, "context">;
export type FileContentUnsupportedReason = "binary" | "encoding" | "too_large" | "non_text";

export type FileDiffResult = { readonly comparison?: HistoricalComparisonIdentity } & (
	| { kind: "not_changed" }
	| {
			kind: "unavailable";
			path: string;
			baseline: { kind: "synthetic"; planPath: string };
			diagnostic: Extract<ComparisonDiagnostic, { path: string }>;
	  }
	| (FileDiffMetadata &
			(
				| { kind: "text"; patch: string }
				| { kind: "metadata_only" }
				| { kind: "unsupported"; reason: "binary" | "encoding" | "too_large"; limitBytes?: number }
			))
);

export type FileContentResult = { readonly comparison?: HistoricalComparisonIdentity } & (
	| { kind: "not_changed" }
	| {
			kind: "unavailable";
			path: string;
			baseline: { kind: "synthetic"; planPath: string };
			diagnostic: Extract<ComparisonDiagnostic, { path: string }>;
	  }
	| (FileContentMetadata &
			(
				| { kind: "text"; side: "base" | "current"; content: string }
				| { kind: "unsupported"; reason: FileContentUnsupportedReason; limitBytes?: number }
			))
);
