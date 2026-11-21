import type { ServerHubSelection } from "@forge/api-contract";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { read, readPolicy } from "../../../../Internal/readPolicy";

function selectionOptions() {
	return queryOptions({
		queryKey: ["server-hub-selection"],
		queryFn: ({ signal }) => read<ServerHubSelection>("/api/server-hub/selection", signal),
		...readPolicy,
	});
}

export async function refreshServerHubSelection(client: QueryClient) {
	const queryKey = selectionOptions().queryKey;
	// A first inspection without cached data would otherwise be reused across reload.
	await client.cancelQueries({ queryKey, exact: true });
	await client.refetchQueries({ queryKey, exact: true, type: "all" });
}

export function useServerHubSelection() {
	return useQuery(selectionOptions());
}
