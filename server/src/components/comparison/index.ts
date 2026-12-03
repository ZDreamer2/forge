export type {
	ComparisonSource,
	DiscoveredComparison,
	MaterializedComparison,
} from "./internal/comparison-source.ts";
export type {
	Baseline,
	ChunkPlanIdentity,
	ComparisonDiagnostic,
	FileDiffResult,
	FilePatchContext,
	FileSide,
	GitLabMrIdentity,
} from "./internal/file-diff-result.ts";

export type { ComparisonSelection } from "./internal/selection.ts";
export { comparisonSelectionKey, isChunkPlanPath } from "./internal/selection.ts";
export {
	ComparisonUnavailableError,
	GitLabMrError,
	InvalidComparisonSelectionError,
} from "./internal/source-errors.ts";
export { createChunkPlanComparison } from "./internal/sources/chunk-plan/index.ts";
export { createGitLabMrAcquisition, createGitLabMrComparisonFactory } from "./internal/sources/gitlab-mr/index.ts";
export { createWorkingComparison, SourceForbiddenError } from "./internal/sources/working-changes/index.ts";
