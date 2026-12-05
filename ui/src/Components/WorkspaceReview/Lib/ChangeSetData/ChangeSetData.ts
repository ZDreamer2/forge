import type { GitLabMrIdentity, GitLabMrSelection, WorkspaceFileDiff } from "@forge/api-contract";
import { type QueryClient, queryOptions, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import {
	type ComparisonSelection,
	comparisonIdentity,
	comparisonQuery,
	sameHistoricalPin,
	workingChanges,
} from "../../Internal/comparisonSelection";
import type { WorkspaceAnalysis } from "../../Internal/guidance";
import { read, readPolicy } from "../../Internal/readPolicy";

export async function resolveMergeRequest(
	link: string,
	signal: AbortSignal,
): Promise<GitLabMrSelection | { kind: "invalid" | "unavailable" }> {
	const query = new URLSearchParams({ url: link });
	const response = await fetch(new URL(`/api/changes/gitlab-mr/resolve?${query}`, window.location.href), {
		cache: "no-store",
		signal,
	});
	if (response.status === 400) return { kind: "invalid" };
	if (response.status === 503) return { kind: "unavailable" };
	if (!response.ok) throw new Error("Merge request resolution failed");
	return response.json();
}

function analysisRead(selection: ComparisonSelection) {
	return queryOptions({
		...readPolicy,
		queryKey: ["workspace", "analysis", comparisonIdentity(selection)],
		queryFn: ({ signal }) => {
			const search = comparisonQuery(selection).toString();
			return read<WorkspaceAnalysis>(`/api/changes/analysis${search ? `?${search}` : ""}`, signal);
		},
	});
}
const filePrefix = ["workspace", "file"] as const;
function selectionPrefix(selection: ComparisonSelection) {
	return [...filePrefix, comparisonIdentity(selection)] as const;
}
function fileKey(selection: ComparisonSelection, path: string, context: 3 | "all") {
	return [...selectionPrefix(selection), path, context] as const;
}

async function retireComplete(queryClient: QueryClient, selection: ComparisonSelection, path?: string) {
	const filter = {
		queryKey: path === undefined ? selectionPrefix(selection) : [...selectionPrefix(selection), path],
		predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey[4] === "all",
	};
	await queryClient.cancelQueries(filter);
	// Reset instead of remove: the selected reader remains subscribed to this entry.
	await queryClient.resetQueries(filter);
}

function fileRead(queryClient: QueryClient, selection: ComparisonSelection, path: string, context: 3 | "all") {
	return queryOptions({
		...readPolicy,
		queryKey: fileKey(selection, path, context),
		gcTime: 0,
		queryFn: async ({ signal }) => {
			// Every short read starts a new observation, even if that read later fails.
			if (context === 3) await retireComplete(queryClient, selection, path);
			signal.throwIfAborted();
			const search = comparisonQuery(selection);
			search.set("path", path);
			search.set("context", String(context));
			return read<WorkspaceFileDiff>(`/api/changes/file?${search}`, signal);
		},
	});
}

export function useChangeSetAnalysis(selection: ComparisonSelection = workingChanges, enabled = true) {
	const queryClient = useQueryClient();
	const analysisOptions = analysisRead(selection);
	const analysis = useQuery({ ...analysisOptions, enabled });
	const identity = enabled ? comparisonIdentity(selection) : undefined;
	const lifetime = useRef<{ refresh?: Promise<void> } | undefined>(undefined);
	const [refreshing, setRefreshing] = useState(false);
	const [newDiff, setNewDiff] = useState<GitLabMrIdentity>();
	useLayoutEffect(() => {
		lifetime.current = identity === undefined ? undefined : {};
		setRefreshing(false);
		setNewDiff(undefined);
		return () => {
			lifetime.current = undefined;
		};
	}, [identity]);
	const filesUpdating = useIsFetching({
		queryKey: selectionPrefix(selection),
		predicate: (query) => query.queryKey[4] === 3,
	});
	const accepted = analysis.data?.comparison;
	function refresh() {
		const scope = lifetime.current;
		if (!scope || identity === undefined) return Promise.resolve();
		if (scope.refresh) return scope.refresh;
		setRefreshing(true);
		setNewDiff(undefined);
		scope.refresh = (async () => {
			await queryClient.cancelQueries({ queryKey: selectionPrefix(selection) });
			if (lifetime.current !== scope) return;
			await retireComplete(queryClient, selection);
			if (lifetime.current !== scope) return;
			const prior = queryClient.getQueryData(analysisOptions.queryKey)?.comparison;
			// Analysis publishes server discovery before the current file reader reuses it.
			await queryClient.refetchQueries(
				{ queryKey: analysisOptions.queryKey, exact: true, type: "active" },
				{ cancelRefetch: false },
			);
			if (lifetime.current !== scope) return;
			const settled = queryClient.getQueryState(analysisOptions.queryKey);
			const pin = settled?.data?.comparison;
			if (
				settled?.status === "success" &&
				prior?.kind === "gitlab-mr" &&
				pin?.kind === "gitlab-mr" &&
				prior.repository === pin.repository &&
				prior.iid === pin.iid &&
				prior.versionId !== pin.versionId
			) {
				setNewDiff(pin);
			}

			const nodes = settled?.data?.nodes;
			const activeShort = {
				queryKey: selectionPrefix(selection),
				type: "active" as const,
				predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => {
					const path = queryKey[3];
					return queryKey[4] === 3 && typeof path === "string" && !!nodes?.[path]?.kind;
				},
			};
			// A file opened during analysis may still be reading the old discovery.
			await queryClient.cancelQueries(activeShort);
			if (lifetime.current !== scope) return;
			await queryClient.refetchQueries(activeShort, { cancelRefetch: false });
		})().finally(() => {
			delete scope.refresh;
			if (lifetime.current === scope) setRefreshing(false);
		});
		return scope.refresh;
	}

	return {
		analysis,
		newDiff: identity !== undefined && accepted?.kind === "gitlab-mr" && sameHistoricalPin(newDiff, accepted),
		updating: refreshing || analysis.isFetching || filesUpdating > 0,
		refreshing,
		refresh,
	};
}

export function useSelectedFile(path: string, selection: ComparisonSelection = workingChanges) {
	const queryClient = useQueryClient();
	const file = useQuery({
		...fileRead(queryClient, selection, path, 3),
		refetchOnMount: "always",
		// Observation identity also depends on Query state outside the tracked result fields.
		notifyOnChangeProps: "all",
	});
	const complete = useQuery({ ...fileRead(queryClient, selection, path, "all"), enabled: false });
	return {
		file,
		complete,
		// Query counts accepted responses even when structural sharing preserves identical data.
		observation: queryClient.getQueryState(fileKey(selection, path, 3))?.dataUpdateCount ?? 0,
		reload: () => file.refetch({ cancelRefetch: false }),
		loadComplete: () => {
			// Complete context requires a successful short observation. A failed replacement
			// must recover that short read before expansion can resume.
			const short = queryClient.getQueryCache().find({ queryKey: fileKey(selection, path, 3), exact: true });
			if (!short?.isActive() || short.state.status !== "success" || short.state.fetchStatus === "fetching")
				return Promise.resolve(complete);
			return complete.refetch({ cancelRefetch: false });
		},
	};
}
