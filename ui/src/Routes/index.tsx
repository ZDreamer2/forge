import { createFileRoute, useLocation } from "@tanstack/react-router";
import { WorkspaceReview } from "../Components/WorkspaceReview/WorkspaceReview";
import {
	destinationSearchFields,
	parseAddress,
	workingChanges,
} from "../Components/WorkspaceReview/WorkspaceReviewApi";

type SelectionSearch = {
	resume?: string;
	view?: string;
	document?: string;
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

export const Route = createFileRoute("/")({
	validateSearch: (search: Record<string, unknown>): SelectionSearch => search as SelectionSearch,
	component: WorkspacePage,
});

function WorkspacePage() {
	const location = useLocation();
	const search = location.search as SelectionSearch;
	const navigate = Route.useNavigate();
	const parsed = parseAddress(search);
	const selection = parsed === "resume" ? undefined : parsed;
	return (
		<WorkspaceReview
			selectedPath={selection?.path}
			invalidSelection={!parsed}
			resuming={parsed === "resume"}
			destination={selection?.destination ?? workingChanges}
			address={location.href}
			onDestinationChange={(next, { path, replace = false } = {}) => {
				void navigate({ to: "/", search: destinationSearchFields(next, path), replace });
			}}
			onNavigate={(path, replace = false) => {
				void navigate({
					to: "/",
					search: destinationSearchFields(selection?.destination ?? workingChanges, path),
					replace,
				});
			}}
		/>
	);
}
