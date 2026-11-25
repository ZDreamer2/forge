import { createFileRoute } from "@tanstack/react-router";
import { type ComparisonSelection, WorkspaceReview } from "../Components/WorkspaceReview/WorkspaceReview";

type SelectionSearch = {
	path?: string | undefined;
	comparison?: string;
	planPath?: string;
	invalidSelection?: boolean;
};
function normalized(value: unknown, root = false): value is string {
	return (
		typeof value === "string" &&
		!!value &&
		!value.includes("\0") &&
		!/^[A-Za-z]:/.test(value) &&
		((root && value === ".") ||
			value.split("/").every((part) => !!part && part !== "." && part !== ".." && part.toLowerCase() !== ".git"))
	);
}
function invalidAddress(search: Record<string, unknown>) {
	const { path, comparison, planPath } = search;
	return (
		(path !== undefined && !normalized(path, true)) ||
		(comparison !== undefined && comparison !== "working-changes" && comparison !== "chunk-plan") ||
		(comparison === "chunk-plan"
			? !normalized(planPath) ||
				planPath.includes("\\") ||
				!(planPath === "ChunkPlan.md" || planPath.endsWith("/ChunkPlan.md"))
			: planPath !== undefined) ||
		Object.keys(search).some((key) => !["path", "comparison", "planPath"].includes(key))
	);
}
export const Route = createFileRoute("/")({
	validateSearch: (search: Record<string, unknown>): SelectionSearch => search as SelectionSearch,
	component: WorkspacePage,
});
function WorkspacePage() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const selection: ComparisonSelection =
		search.comparison === "chunk-plan" && typeof search.planPath === "string"
			? { kind: "chunk-plan", planPath: search.planPath }
			: { kind: "working-changes" };
	return (
		<WorkspaceReview
			selectedPath={typeof search.path === "string" ? search.path : undefined}
			invalidSelection={invalidAddress(search)}
			comparison={selection}
			onComparisonChange={(next) => {
				void navigate({
					to: "/",
					search: next.kind === "working-changes" ? {} : { comparison: next.kind, planPath: next.planPath },
				});
			}}
			onNavigate={(path, replace = false) => {
				void navigate({
					to: "/",
					search: { ...search, ...(path === undefined ? { path: undefined } : { path }) },
					replace,
				});
			}}
		/>
	);
}
