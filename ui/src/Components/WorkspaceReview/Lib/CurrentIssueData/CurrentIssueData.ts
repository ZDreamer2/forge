import type { CurrentIssueContext, CurrentIssueSelectionInput, IssueChoices } from "@forge/api-contract";
import {
	type QueryClient,
	queryOptions,
	skipToken,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { configurationMutations } from "../../Internal/configurationMutationKeys";
import { read, readPolicy } from "../../Internal/readPolicy";
import { reconcileSelectedIssue } from "../ChunkPlansData/ChunkPlansData";
import { refreshIssueDocuments } from "../IssueDocumentsData/IssueDocumentsData";

const currentIssueUrl = "/api/issues/current";
const issueRead = queryOptions({
	...readPolicy,
	queryKey: ["current-issue"],
	queryFn: ({ signal }) => read<CurrentIssueContext>(currentIssueUrl, signal),
});
const reloadFailure = queryOptions({
	queryKey: ["current-issue-reload-failed"],
	queryFn: skipToken,
	initialData: false,
	gcTime: Infinity,
});

export async function refreshCurrentIssue(client: QueryClient, reloadFailed: boolean) {
	await client.cancelQueries({ queryKey: issueRead.queryKey, exact: true });
	if (!reloadFailed) await client.refetchQueries({ queryKey: issueRead.queryKey, exact: true, type: "all" });
	client.setQueryData(reloadFailure.queryKey, reloadFailed);
}

export function reconcileObservedCurrentIssue(client: QueryClient, next: CurrentIssueContext) {
	if (client.isMutating(configurationMutations.all)) return;
	const state = client.getQueryState(issueRead.queryKey);
	if (state?.fetchStatus !== "idle") return;
	const prior = state.data;
	// An unchanged observation cannot clear a failed reload or inspection warning.
	if (!prior && state.status !== "error") return;
	if (
		prior?.status === next.status &&
		prior.stale === next.stale &&
		prior.issue?.forgeDirectory === next.issue?.forgeDirectory &&
		prior.issue?.id === next.issue?.id
	)
		return;

	client.setQueryData(issueRead.queryKey, next);
	if (!next.stale) client.setQueryData(reloadFailure.queryKey, false);
	const directory = next.issue?.forgeDirectory ?? null;
	void reconcileSelectedIssue(client, directory);
	void refreshIssueDocuments(client, directory);
}

export function useCurrentIssue() {
	const issue = useQuery(issueRead);
	const failure = useQuery(reloadFailure);
	return {
		data: issue.data,
		isError: issue.isError,
		isFetching: issue.isFetching,
		reloadFailed: failure.data === true,
	};
}

export function useIssueChoices(opening: string) {
	return useQuery({
		...readPolicy,
		queryKey: ["issue-choices", opening],
		queryFn: ({ signal }) => read<IssueChoices>("/api/issues/choices", signal),
		gcTime: 0,
	});
}

export class IssueSelectionError extends Error {
	readonly outcome: "rejected" | "unconfirmed";

	constructor(outcome: "rejected" | "unconfirmed") {
		super(outcome === "rejected" ? "Current issue selection rejected" : "Current issue selection unconfirmed");
		this.outcome = outcome;
	}
}

async function selectCurrentIssue(input: CurrentIssueSelectionInput) {
	try {
		const response = await fetch(new URL(currentIssueUrl, window.location.href), {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		});
		if (response.status === 400) throw new IssueSelectionError("rejected");
		if (!response.ok) throw new IssueSelectionError("unconfirmed");
		const context: CurrentIssueContext = await response.json();
		if (
			context.status !== "selected" ||
			context.issue.forgeDirectory !== input.forgeDirectory ||
			(context.issue.id !== null && typeof context.issue.id !== "string") ||
			context.stale !== false
		) {
			throw new IssueSelectionError("unconfirmed");
		}
		return context;
	} catch (error) {
		throw error instanceof IssueSelectionError ? error : new IssueSelectionError("unconfirmed");
	}
}

export function useSelectCurrentIssue() {
	const client = useQueryClient();
	return useMutation({
		mutationKey: configurationMutations.selectIssue.mutationKey,
		mutationFn: selectCurrentIssue,
		networkMode: "always",
		retry: false,
		onSuccess: async (context) => {
			await client.cancelQueries({ queryKey: issueRead.queryKey, exact: true });
			await reconcileSelectedIssue(client, context.issue.forgeDirectory);
			void refreshIssueDocuments(client, context.issue.forgeDirectory);
			client.setQueryData(reloadFailure.queryKey, false);
			client.setQueryData(issueRead.queryKey, context);
		},
	});
}
