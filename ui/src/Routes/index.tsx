import { createFileRoute, useLocation } from "@tanstack/react-router";
import { type ComparisonSelection, WorkspaceReview } from "../Components/WorkspaceReview/WorkspaceReview";
import { comparisonSearchFields, isGitRevision } from "../Components/WorkspaceReview/WorkspaceReviewApi";

type SelectionSearch = {
	path?: string | undefined;
	comparison?: string;
	planPath?: string;
	repo?: string;
	mr?: string;
	mode?: string;
	commit?: string;
	base?: string;
	head?: string;
};

function segments(value: string) {
	return value.split("/").every((part) => !!part && part !== "." && part !== "..");
}

function reviewPath(value: unknown, literal: boolean, root = false): value is string {
	return (
		typeof value === "string" &&
		!value.includes("\0") &&
		(literal || !/^[A-Za-z]:/.test(value)) &&
		((root && value === ".") || (segments(value) && !value.split("/").some((part) => part.toLowerCase() === ".git")))
	);
}

function repositoryPath(value: unknown): value is string {
	return typeof value === "string" && (value === "." || (!/[\\:\0]/.test(value) && segments(value)));
}

function parseSelection(search: Record<string, unknown>): ComparisonSelection | undefined {
	const { path, comparison, planPath, repo, mr, mode, commit, base, head } = search;
	const historical = comparison === "gitlab-mr" || comparison === "git-commits";
	if (path !== undefined && !reviewPath(path, historical, true)) return;
	const allowed = ["path", "comparison"];
	if (comparison === "chunk-plan") allowed.push("planPath");
	if (comparison === "gitlab-mr") allowed.push("repo", "mr");
	if (comparison === "git-commits") {
		allowed.push("repo", "mode", ...(mode === "single" ? ["commit"] : ["base", "head"]));
	}
	if (Object.keys(search).some((key) => !allowed.includes(key))) return;

	if (comparison === undefined || comparison === "working-changes") return { kind: "working-changes" };
	if (comparison === "chunk-plan") {
		if (
			reviewPath(planPath, false) &&
			!planPath.includes("\\") &&
			(planPath === "ChunkPlan.md" || planPath.endsWith("/ChunkPlan.md"))
		) {
			return { kind: "chunk-plan", planPath };
		}
	}
	if (
		comparison === "gitlab-mr" &&
		repositoryPath(repo) &&
		typeof mr === "string" &&
		/^[1-9][0-9]*$/.test(mr) &&
		Number.isSafeInteger(Number(mr))
	) {
		return { kind: "gitlab-mr", repository: repo, iid: Number(mr) };
	}
	if (comparison === "git-commits" && repositoryPath(repo)) {
		if (mode === "single" && isGitRevision(commit)) return { kind: comparison, repository: repo, mode, commit };
		if (mode === "range" && isGitRevision(base) && isGitRevision(head)) {
			return { kind: comparison, repository: repo, mode, base, head };
		}
	}
}

export const Route = createFileRoute("/")({
	validateSearch: (search: Record<string, unknown>): SelectionSearch => search as SelectionSearch,
	component: WorkspacePage,
});

function WorkspacePage() {
	const location = useLocation();
	const search = location.search as SelectionSearch;
	const navigate = Route.useNavigate();
	const selection = parseSelection(search);
	return (
		<WorkspaceReview
			selectedPath={typeof search.path === "string" ? search.path : undefined}
			invalidSelection={!selection}
			comparison={selection ?? { kind: "working-changes" }}
			address={location.href}
			onComparisonChange={(next) => {
				void navigate({ to: "/", search: comparisonSearchFields(next) });
			}}
			onNavigate={(path, replace = false) => {
				void navigate({ to: "/", search: { ...search, path }, replace });
			}}
		/>
	);
}
