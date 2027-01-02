export type {
	ComparisonSource,
	DiscoveredComparison,
	FileSizeObservation,
	FileTextObservation,
	MaterializedComparison,
	ObservationSide,
	ScopedMaterializedComparison,
} from "./internal/comparison-source.ts";
export type {
	Baseline,
	ChunkPlanIdentity,
	ComparisonDiagnostic,
	FileContentResult,
	FileContentUnsupportedReason,
	FileDiffResult,
	FilePatchContext,
	FileSide,
	GitCommitsIdentity,
	GitLabMrIdentity,
	HistoricalComparisonIdentity,
} from "./internal/file-diff-result.ts";

export type { ComparisonSelection, GitCommitsSelection } from "./internal/selection.ts";
export { comparisonSelectionKey, isChunkPlanPath, isGitRevision } from "./internal/selection.ts";
export {
	ComparisonUnavailableError,
	GitLabMrError,
	HistoricalComparisonError,
	InvalidComparisonSelectionError,
	LocalGitComparisonError,
} from "./internal/source-errors.ts";
export { createChunkPlanComparison } from "./internal/sources/chunk-plan/index.ts";
export {
	createGitCommitLinkResolver,
	createGitCommitsComparisonFactory,
} from "./internal/sources/git-commits/index.ts";
export { createGitLabMrAcquisition, createGitLabMrComparisonFactory } from "./internal/sources/gitlab-mr/index.ts";
export { createWorkingComparison, SourceForbiddenError } from "./internal/sources/working-changes/index.ts";
