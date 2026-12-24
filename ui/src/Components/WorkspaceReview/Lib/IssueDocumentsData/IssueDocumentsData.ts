import type { CurrentIssueDocuments } from "@forge/api-contract";
import { type QueryClient, queryOptions, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";

// Both a failed read and an interrupted invalidation leave stale data. Only
// reconciliation interrupted by leaving Issue should resume on return.
const pendingRefresh = new WeakSet<QueryClient>();
const documentsRead = queryOptions({
	...readPolicy,
	queryKey: ["issue-documents"],
	queryFn: async ({ client, signal }) => {
		try {
			return await read<CurrentIssueDocuments>("/api/issues/current/documents", signal);
		} finally {
			if (!signal.aborted) pendingRefresh.delete(client);
		}
	},
});
const documentsFilter = { queryKey: documentsRead.queryKey, exact: true } as const;

export function useIssueDocuments() {
	const client = useQueryClient();
	return useQuery({ ...documentsRead, refetchOnMount: () => pendingRefresh.has(client) });
}

export function useIssueDocumentsFetching() {
	return useIsFetching(documentsFilter) > 0;
}

export function refreshIssueDocuments(client: QueryClient, selectedDirectory?: string | null) {
	// Retire even an initial read, which invalidation alone could reuse.
	void client.cancelQueries(documentsFilter);
	pendingRefresh.add(client);
	const prior = client.getQueryData(documentsRead.queryKey);
	// A dataless error would otherwise suppress the next mount's read.
	if (!prior || (selectedDirectory !== undefined && (prior.issue?.forgeDirectory ?? null) !== selectedDirectory)) {
		return client.resetQueries(documentsFilter);
	}
	return client.invalidateQueries({ ...documentsFilter, refetchType: "active" });
}
