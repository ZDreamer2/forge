import type { ChunkPlanCatalog } from "@forge/api-contract";
import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";

const catalogKey = ["chunk-plans"] as const;
// A transport failure leaves the accepted configuration unknown to this client.
// Listing retry can recover I/O, but only a settled successful reload clears that fact.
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
export async function refreshChunkPlans(client: QueryClient, reloadFailed?: boolean) {
	await client.cancelQueries({ queryKey: catalogKey, exact: true });
	if (reloadFailed !== undefined) {
		client.setQueryDefaults(reloadFailureKey, { gcTime: Number.POSITIVE_INFINITY });
		client.setQueryData(reloadFailureKey, reloadFailed);
	}
	if (client.getQueryData<boolean>(reloadFailureKey))
		client.setQueryData<ChunkPlanCatalog>(catalogKey, (prior) => (prior ? { ...prior, stale: true } : prior));
	await client.refetchQueries({ queryKey: catalogKey, exact: true, type: "all" });
}
export function useChunkPlans() {
	const client = useQueryClient();
	const catalog = useQuery(catalogRead(client));
	return { catalog, refresh: () => refreshChunkPlans(client) };
}
