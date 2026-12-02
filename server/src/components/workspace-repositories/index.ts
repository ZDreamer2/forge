export { createScope, inside, repositoryExclusions } from "./internal/boundaries.ts";
export {
	OutsideLiveRepositoryScope,
	requireLiveRepositoryRoot,
	requireLiveRepositoryScope,
} from "./internal/live-scope.ts";
export { resolveRepositories } from "./internal/repositories.ts";
export type { RepositoryResolution } from "./internal/types.ts";
