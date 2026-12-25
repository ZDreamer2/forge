import type { CrossWorkspaceAgents, WorkspaceAgents } from "@forge/api-contract";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { read, readPolicy } from "../../../../Internal/readPolicy";

function localOptions() {
	return queryOptions({
		...readPolicy,
		queryKey: ["workspace-agents", "local"],
		queryFn: ({ signal }) => read<WorkspaceAgents>("/api/workspace/agents", signal),
		refetchInterval: 2_000,
		refetchIntervalInBackground: false,
	});
}

function crossOptions() {
	return queryOptions({
		...readPolicy,
		queryKey: ["workspace-agents", "cross"],
		queryFn: ({ signal }) => read<CrossWorkspaceAgents>("/api/workspaces/agents", signal),
		refetchInterval: 5_000,
		refetchIntervalInBackground: false,
	});
}

function latest(local: WorkspaceAgents | undefined, cross: WorkspaceAgents | undefined) {
	// Peer discovery can delay delivery across several local polls. Ties and invalid dates favor local.
	if (!local) return cross;
	return cross && Date.parse(cross.observedAt) > Date.parse(local.observedAt) ? cross : local;
}

export function useWorkspaceAgents() {
	const local = useQuery(localOptions());
	const cross = useQuery(crossOptions());
	const current = latest(local.data, cross.data?.current);
	let notice: string | null = null;
	if (cross.isError && local.isError) {
		notice = current ? "Agent activity may be stale" : "Agent activity unavailable";
	} else if (cross.isError) {
		notice = "Peer agents unavailable";
	}
	return {
		current,
		servers: cross.data?.servers,
		localPending: local.isPending,
		crossPending: cross.isPending,
		notice,
	};
}
