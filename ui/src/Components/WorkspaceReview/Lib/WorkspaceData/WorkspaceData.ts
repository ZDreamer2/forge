import type { WorkspaceIdentity } from "@forge/api-contract";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";

const workspaceRead = queryOptions({
	...readPolicy,
	queryKey: ["workspace"],
	queryFn: ({ signal }) => read<WorkspaceIdentity>("/api/workspace", signal),
});

// A page can outlive the server at its origin. Do not reuse the mounted identity or an older in-flight Refresh.
export async function readWorkspaceRoot() {
	const response = await fetch(new URL("/api/workspace", window.location.href), {
		cache: "no-store",
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
	});
	if (!response.ok) throw new Error(`Workspace verification failed (${response.status})`);
	const identity: WorkspaceIdentity = await response.json();
	return identity.workspace.root;
}

export function useWorkspaceIdentity() {
	const workspace = useQuery(workspaceRead);
	return {
		workspace,
		updating: workspace.isFetching,
		refresh: () => workspace.refetch({ cancelRefetch: false }),
	};
}
