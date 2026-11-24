export type {
	ComparisonIdentity,
	ComparisonSource,
	DiscoveredComparison,
	MaterializedComparison,
} from "./internal/comparison-source.ts";
export type { Baseline, FileDiffResult, FilePatchContext, FileSide } from "./internal/file-diff-result.ts";
export { createWorkingComparison, SourceForbiddenError } from "./internal/sources/working-changes/index.ts";
