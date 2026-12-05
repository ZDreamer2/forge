import {
	type ComparisonSelection,
	type ComparisonSource,
	ComparisonUnavailableError,
	type GitCommitsSelection,
	GitLabMrError,
	InvalidComparisonSelectionError,
	isChunkPlanPath,
	isGitRevision,
	LocalGitComparisonError,
} from "../components/comparison/index.ts";
import { validRepositoryPath } from "../components/workspace-config/index.ts";
import type { RepositoryResolution } from "../components/workspace-repositories/index.ts";

type AvailableRepository = Extract<RepositoryResolution, { status: "available" }>;

type GitLabMrInput = {
	readonly repository: AvailableRepository;
	readonly iid: number;
};

type Deps = {
	readonly repositories: readonly RepositoryResolution[];
	readonly workingChanges: ComparisonSource;
	readonly createGitLabMr?: (input: GitLabMrInput) => ComparisonSource;
	readonly createGitCommits?: (input: {
		readonly repository: AvailableRepository;
		readonly selection: GitCommitsSelection;
	}) => ComparisonSource;
	readonly createChunkPlan?: (input: { readonly planPath: string }) => ComparisonSource;
};

export function createComparisonSelector({
	repositories,
	workingChanges,
	createGitLabMr,
	createGitCommits,
	createChunkPlan,
}: Deps) {
	return (selection: ComparisonSelection): ComparisonSource => {
		switch (selection.kind) {
			case "working-changes":
				return workingChanges;
			case "gitlab-mr": {
				if (!Number.isSafeInteger(selection.iid) || selection.iid <= 0)
					throw new InvalidComparisonSelectionError("Invalid GitLab MR IID");
				if (!createGitLabMr) throw new GitLabMrError("GitLab MR comparison is not available");
				const repository = repositories.find(({ path }) => path === selection.repository);
				if (repository?.status !== "available") throw new GitLabMrError("Selected repository is not available");
				return createGitLabMr({ repository, iid: selection.iid });
			}
			case "git-commits": {
				const validRevisions =
					selection.mode === "single"
						? isGitRevision(selection.commit)
						: selection.mode === "range" && isGitRevision(selection.base) && isGitRevision(selection.head);
				if (!validRepositoryPath(selection.repository) || !validRevisions)
					throw new InvalidComparisonSelectionError("Invalid local Git comparison");
				const repository = repositories.find(({ path }) => path === selection.repository);
				if (repository?.status !== "available" || !createGitCommits)
					throw new LocalGitComparisonError("Selected local Git repository is not available");
				return createGitCommits({ repository, selection });
			}
			case "chunk-plan": {
				if (!createChunkPlan) throw new ComparisonUnavailableError("ChunkPlan preview is not available");
				if (!isChunkPlanPath(selection.planPath)) throw new InvalidComparisonSelectionError("Invalid ChunkPlan path");
				return createChunkPlan({ planPath: selection.planPath });
			}
		}
	};
}
