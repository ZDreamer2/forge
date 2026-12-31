import type { CurrentIssueContext, WorkspaceSummaries } from "@forge/api-contract";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";
import { reconcileObservedCurrentIssue } from "../CurrentIssueData/CurrentIssueData";

// A slow peer can keep an observation in flight across an entire local mutation.
const epochs = new WeakMap<QueryClient, number>();
export function bumpSummaryEpoch(client: QueryClient) {
	epochs.set(client, (epochs.get(client) ?? 0) + 1);
}

function summariesRead(refresh: boolean) {
	return queryOptions({
		...readPolicy,
		queryKey: ["workspace-summaries"],
		queryFn: async ({ client, signal }) => {
			const epoch = epochs.get(client);
			const path = refresh ? "/api/workspaces/summaries?refresh=1" : "/api/workspaces/summaries";
			const result = await read<WorkspaceSummaries>(path, signal);
			if (!signal.aborted && epochs.get(client) === epoch) {
				reconcileObservedCurrentIssue(client, result.current.currentIssue);
			}
			return result;
		},
	});
}

const ordinary = summariesRead(false);
export function useWorkspaceSummaries() {
	return useQuery({ ...ordinary, refetchInterval: 30_000, refetchIntervalInBackground: false });
}

export function syncCurrentIssueSummary(client: QueryClient, currentIssue: CurrentIssueContext) {
	// Cancellation reverts an in-flight poll to its previous snapshot; do it before patching.
	void client.cancelQueries({ queryKey: ordinary.queryKey, exact: true });
	const query = client.getQueryCache().find<WorkspaceSummaries>({ queryKey: ordinary.queryKey });
	const prior = query?.state.data;
	// setQueryData would clear the aggregate read error. A save confirms only the active issue,
	// not the retained peer or Git observations, so preserve request state and timestamps.
	if (query && prior) query.setState({ data: { ...prior, current: { ...prior.current, currentIssue } } });
}

export async function refreshWorkspaceSummaries(client: QueryClient, { refresh }: { refresh: boolean }) {
	if (!client.getQueryState(ordinary.queryKey)) return;
	await client.cancelQueries({ queryKey: ordinary.queryKey, exact: true });
	// Force Git only for this request. The polling observer keeps its ordinary query function.
	await client.prefetchQuery({ ...summariesRead(refresh), staleTime: 0 });
}
