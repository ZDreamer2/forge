import {
	type ComparisonSelection,
	type ComparisonSource,
	ComparisonUnavailableError,
	InvalidComparisonSelectionError,
	isChunkPlanPath,
} from "../components/comparison/index.ts";
import type { RepositoryResolution } from "../components/workspace-repositories/index.ts";

type GitLabMrInput = {
	readonly repository: Extract<RepositoryResolution, { status: "available" }>;
	readonly iid: number;
};

type Deps = {
	readonly repositories: readonly RepositoryResolution[];
	readonly workingChanges: ComparisonSource;
	readonly createGitLabMr?: (input: GitLabMrInput) => ComparisonSource;
	readonly createChunkPlan?: (input: { readonly planPath: string }) => ComparisonSource;
};

export function createComparisonSelector({ repositories, workingChanges, createGitLabMr, createChunkPlan }: Deps) {
	return (selection: ComparisonSelection): ComparisonSource => {
		switch (selection.kind) {
			case "working-changes":
				return workingChanges;
			case "gitlab-mr": {
				if (!createGitLabMr) throw new ComparisonUnavailableError("GitLab MR comparison is not available");
				if (!Number.isSafeInteger(selection.iid) || selection.iid <= 0)
					throw new InvalidComparisonSelectionError("Invalid GitLab MR IID");
				const repository = repositories.find(({ path }) => path === selection.repository);
				if (repository?.status !== "available")
					throw new ComparisonUnavailableError("Selected repository is not available");
				return createGitLabMr({ repository, iid: selection.iid });
			}
			case "chunk-plan": {
				if (!createChunkPlan) throw new ComparisonUnavailableError("ChunkPlan preview is not available");
				if (!isChunkPlanPath(selection.planPath)) throw new InvalidComparisonSelectionError("Invalid ChunkPlan path");
				return createChunkPlan({ planPath: selection.planPath });
			}
		}
	};
}
