import type { CurrentIssueContext } from "@forge/api-contract";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";

const issueRead = queryOptions({
	...readPolicy,
	queryKey: ["current-issue"],
	queryFn: ({ signal }) => read<CurrentIssueContext>("/api/issues/current", signal),
});

export async function refreshCurrentIssue(client: QueryClient) {
	// Retire pre-reload observations before rereading the newly accepted context.
	await client.cancelQueries({ queryKey: issueRead.queryKey, exact: true });
	await client.refetchQueries({ queryKey: issueRead.queryKey, exact: true, type: "all" });
}

export function useCurrentIssue() {
	return useQuery(issueRead);
}
