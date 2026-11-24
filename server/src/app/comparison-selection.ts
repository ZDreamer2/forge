import type { ComparisonSource } from "../components/comparison/index.ts";
import type { RepositoryResolution } from "../components/workspace-repositories/index.ts";

export type ComparisonSelection =
	| { readonly kind: "working-changes" }
	| { readonly kind: "gitlab-mr"; readonly repository: string; readonly iid: number }
	| { readonly kind: "chunk-plan"; readonly planPath: string };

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

function isChunkPlanPath(path: string): boolean {
	if (path.includes("\0") || path.includes("\\") || /^[a-z]:/i.test(path)) return false;
	const parts = path.split("/");
	return (
		parts.at(-1) === "ChunkPlan.md" &&
		parts.every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}

export function createComparisonSelector({ repositories, workingChanges, createGitLabMr, createChunkPlan }: Deps) {
	return (selection: ComparisonSelection): ComparisonSource => {
		switch (selection.kind) {
			case "working-changes":
				return workingChanges;
			case "gitlab-mr": {
				if (!createGitLabMr) throw new Error("GitLab MR comparison is not available");
				if (!Number.isSafeInteger(selection.iid) || selection.iid <= 0) throw new Error("Invalid GitLab MR IID");
				const repository = repositories.find(({ path }) => path === selection.repository);
				if (repository?.status !== "available") throw new Error("Selected repository is not available");
				return createGitLabMr({ repository, iid: selection.iid });
			}
			case "chunk-plan": {
				if (!createChunkPlan) throw new Error("ChunkPlan preview is not available");
				if (!isChunkPlanPath(selection.planPath)) throw new Error("Invalid ChunkPlan path");
				return createChunkPlan({ planPath: selection.planPath });
			}
		}
	};
}
