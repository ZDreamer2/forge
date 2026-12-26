import { createFileRoute, useLocation } from "@tanstack/react-router";
import { WorkspaceReview } from "../Components/WorkspaceReview/WorkspaceReview";
import {
	destinationSearchFields,
	parseAddress,
	parseHostMode,
	withHostSearch,
	workingChanges,
} from "../Components/WorkspaceReview/WorkspaceReviewApi";

type SelectionSearch = {
	window?: string;
	sidebar?: string;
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
	const host = parseHostMode(search);
	const parsed = parseAddress(search);
	const selection = parsed === "resume" ? undefined : parsed;
	return (
		<WorkspaceReview
			remoteWindow={host.remoteWindow}
			sidebarHidden={host.sidebarHidden}
			selectedPath={selection?.path}
			invalidSelection={!parsed}
			resuming={parsed === "resume"}
			destination={selection?.destination ?? workingChanges}
			address={location.href}
			onRemoteWindowSearch={(nextSearch) => {
				void navigate({ to: "/", search: nextSearch, replace: true });
			}}
			onDestinationChange={(next, { path, replace = false } = {}) => {
				void navigate({ to: "/", search: withHostSearch(destinationSearchFields(next, path), host), replace });
			}}
			onNavigate={(path, replace = false) => {
				void navigate({
					to: "/",
					search: withHostSearch(destinationSearchFields(selection?.destination ?? workingChanges, path), host),
					replace,
				});
			}}
		/>
	);
}
