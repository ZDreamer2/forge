export { baselineBlobSize, FILE_CONTENT_LIMIT, readBaselineBlob } from "./internal/file-blob.ts";
export type { FileComparison, FilePatchInput } from "./internal/file-patch.ts";
export {
	createFilePatch,
	FILE_PATCH_CAPTURE_LIMIT,
	FILE_PATCH_LIMIT,
	FILE_RAW_LIMIT,
	remapFilePatch,
} from "./internal/file-patch.ts";
export type { HistoricalRead } from "./internal/historical-read.ts";
export type { LocalRevisionPin } from "./internal/local-revisions.ts";
export { createLocalRevisions, LocalRevisionError } from "./internal/local-revisions.ts";
export { addedPairStatistics, compareIndexEntries, deletedPairStatistics } from "./internal/pair-statistics.ts";
export type { GitProcess, GitResult } from "./internal/process.ts";
export { createGitProcess, GitOutputLimitError, gitFailure, preflightRepository } from "./internal/process.ts";
export type { RevisionLease, RevisionScope } from "./internal/revision-store.ts";
export { createRevisionStore, RevisionStoreError } from "./internal/revision-store.ts";
export type { IndexEntry } from "./internal/scratch-index.ts";
export { withScratchIndex } from "./internal/scratch-index.ts";
