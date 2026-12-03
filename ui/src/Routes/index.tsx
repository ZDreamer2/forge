import { createFileRoute, useLocation } from "@tanstack/react-router";
import { type ComparisonSelection, WorkspaceReview } from "../Components/WorkspaceReview/WorkspaceReview";

type SelectionSearch = {
	path?: string | undefined;
	comparison?: string;
	planPath?: string;
	repo?: string;
	mr?: string;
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

function parseSelection(search: Record<string, unknown>): ComparisonSelection | undefined {
	const { path, comparison, planPath, repo, mr } = search;
	if (path !== undefined && !reviewPath(path, comparison === "gitlab-mr", true)) return;
	const allowed = ["path", "comparison"];
	if (comparison === "chunk-plan") allowed.push("planPath");
	if (comparison === "gitlab-mr") allowed.push("repo", "mr");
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
		typeof repo === "string" &&
		(repo === "." || (!/[\\:\0]/.test(repo) && segments(repo))) &&
		typeof mr === "string" &&
		/^[1-9][0-9]*$/.test(mr) &&
		Number.isSafeInteger(Number(mr))
	) {
		return { kind: "gitlab-mr", repository: repo, iid: Number(mr) };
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
				let address: SelectionSearch = {};
				if (next.kind === "chunk-plan") address = { comparison: next.kind, planPath: next.planPath };
				if (next.kind === "gitlab-mr") address = { comparison: next.kind, repo: next.repository, mr: String(next.iid) };
				void navigate({ to: "/", search: address });
			}}
			onNavigate={(path, replace = false) => {
				void navigate({ to: "/", search: { ...search, path }, replace });
			}}
		/>
	);
}
