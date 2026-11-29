import type { ChunkPlanCatalog } from "@forge/api-contract";
import { type QueryClient, QueryObserver, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";

const catalogKey = ["chunk-plans"] as const;
// A transport failure leaves the accepted configuration unknown to this client.
// Listing retry can recover I/O. A successful reload or selection confirms issue freshness.
const reloadFailureKey = ["chunk-plans-reload-failed"] as const;
function catalogRead(client: QueryClient) {
	return queryOptions({
		...readPolicy,
		queryKey: catalogKey,
		queryFn: async ({ signal }) => {
			const catalog = await read<ChunkPlanCatalog>("/api/issues/current/chunk-plans", signal);
			return client.getQueryData<boolean>(reloadFailureKey) ? { ...catalog, stale: true } : catalog;
		},
	});
}
function setReloadFailure(client: QueryClient, failed: boolean) {
	client.setQueryDefaults(reloadFailureKey, { gcTime: Number.POSITIVE_INFINITY });
	client.setQueryData(reloadFailureKey, failed);
}

export async function refreshChunkPlans(client: QueryClient, reloadFailed?: boolean) {
	await client.cancelQueries({ queryKey: catalogKey, exact: true });
	if (reloadFailed !== undefined) setReloadFailure(client, reloadFailed);
	if (client.getQueryData<boolean>(reloadFailureKey))
		client.setQueryData<ChunkPlanCatalog>(catalogKey, (prior) => (prior ? { ...prior, stale: true } : prior));
	await client.refetchQueries({ queryKey: catalogKey, exact: true, type: "all" });
}
export async function reconcileSelectedIssue(client: QueryClient, forgeDirectory: string) {
	const filter = { queryKey: catalogKey, exact: true, type: "all" } as const;
	await client.cancelQueries(filter);
	setReloadFailure(client, false);
	const prior = client.getQueryData<ChunkPlanCatalog>(catalogKey);
	// Keep the acknowledgment's read subscribed if the view unmounts.
	const observer = new QueryObserver(client, { ...catalogRead(client), enabled: false });
	const unsubscribe = observer.subscribe(() => {});
	// Reset removes the previous issue's rows and default synchronously before
	// the acknowledged issue is published. The catalog owns the follow-up read.
	if (prior && prior.issue?.forgeDirectory !== forgeDirectory) {
		void client.resetQueries(filter);
	}
	void observer.refetch({ cancelRefetch: false }).finally(unsubscribe);
}

export function useChunkPlans() {
	const client = useQueryClient();
	const catalog = useQuery(catalogRead(client));
	return { catalog, refresh: () => refreshChunkPlans(client) };
}
