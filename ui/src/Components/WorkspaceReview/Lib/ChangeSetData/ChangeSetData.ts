import type { WorkspaceFileDiff } from "@forge/api-contract";
import { type QueryClient, queryOptions, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import {
	type ComparisonSelection,
	comparisonIdentity,
	comparisonQuery,
	workingChanges,
} from "../../Internal/comparisonSelection";
import type { WorkspaceAnalysis } from "../../Internal/guidance";
import { read, readPolicy } from "../../Internal/readPolicy";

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
	const activeRefresh = useRef<{ identity: string; promise: Promise<void> } | undefined>(undefined);
	const identity = comparisonIdentity(selection);
	const currentIdentity = useRef<string | undefined>(undefined);
	currentIdentity.current = enabled ? identity : undefined;
	const filesUpdating = useIsFetching({
		queryKey: selectionPrefix(selection),
		predicate: (query) => query.queryKey[4] === 3,
	});
	return {
		analysis,
		updating: analysis.isFetching || filesUpdating > 0,
		refresh: (selectedPath?: string) => {
			if (!enabled) return Promise.resolve();
			if (activeRefresh.current?.identity === identity) return activeRefresh.current.promise;
			const promise = (async () => {
				await queryClient.cancelQueries({ queryKey: selectionPrefix(selection) });
				await retireComplete(queryClient, selection);
				if (currentIdentity.current !== identity) return;
				// Analysis replaces server discovery before the selected patch reuses it.
				await queryClient.refetchQueries(
					{ queryKey: analysisOptions.queryKey, exact: true, type: "active" },
					{ cancelRefetch: false },
				);
				if (currentIdentity.current !== identity) return;
				await queryClient.refetchQueries(
					{
						queryKey: selectedPath === undefined ? selectionPrefix(selection) : fileKey(selection, selectedPath, 3),
						exact: selectedPath !== undefined,
						type: "active",
						predicate: (query) => query.queryKey[4] === 3,
					},
					{ cancelRefetch: false },
				);
			})().finally(() => {
				if (activeRefresh.current?.promise === promise) activeRefresh.current = undefined;
			});
			activeRefresh.current = { identity, promise };
			return promise;
		},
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
