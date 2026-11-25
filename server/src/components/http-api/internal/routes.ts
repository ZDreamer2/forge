import { Hono } from "hono";
import type { WorkspaceGuidance } from "../../api-contract/index.ts";
import {
	type ComparisonSelection,
	ComparisonUnavailableError,
	type DiscoveredComparison,
	InvalidComparisonSelectionError,
	SourceForbiddenError,
} from "../../comparison/index.ts";
import type { AnalysisNode, AnalysisResult } from "../../tree-analysis/index.ts";
import type { RepositoryResolution } from "../../workspace-repositories/index.ts";
import type { WorkspaceTree } from "../../workspace-tree/index.ts";
import { parseComparisonQuery } from "./comparison-query.ts";
import { parseFileQuery } from "./file-query.ts";
import { workspaceFileDiff } from "./file-wire.ts";
import { apiError, workspaceAnalysis, workspaceChanges, workspaceIdentity } from "./wire.ts";

export type WorkspaceRouteDeps = {
	guidance: WorkspaceGuidance;
	fileRequests: {
		run: <T>(
			work: (signal: AbortSignal, own: <R>(pending: Promise<R>) => Promise<R>) => Promise<T>,
			signal?: AbortSignal,
		) => Promise<T>;
	};
	root: string;
	name: string;
	repositories: readonly RepositoryResolution[];
	discoverComparison: (selection: ComparisonSelection, refresh?: boolean) => Promise<DiscoveredComparison>;
	changesRequests: WorkspaceRouteDeps["analysis"];
	analysis: {
		run: <T>(
			work: (signal: AbortSignal, own: <R>(pending: Promise<R>) => Promise<R>) => Promise<T>,
			signal?: AbortSignal,
		) => Promise<T>;
	};
	analyze: (
		tree: WorkspaceTree,
		options: { signal: AbortSignal; currentByteSize: (node: AnalysisNode, signal: AbortSignal) => Promise<number> },
	) => Promise<AnalysisResult>;
};

export function createWorkspaceRoutes({
	guidance,
	root,
	name,
	repositories,
	discoverComparison,
	changesRequests,
	analysis,
	analyze,
	fileRequests,
}: WorkspaceRouteDeps) {
	const identity = workspaceIdentity(root, name, repositories);
	const routes = new Hono();
	routes.onError((error, context) => {
		if (error instanceof SourceForbiddenError) return context.json(apiError("forbidden"), 403);
		if (error instanceof InvalidComparisonSelectionError || error instanceof ComparisonUnavailableError)
			return context.json(apiError("invalid_request"), 400);
		throw error;
	});
	routes.get("/workspace", (context) => context.json(identity));
	routes.get("/changes", async (context) => {
		const tree = await changesRequests.run(async (signal, own) => {
			const discovery = await discoverComparison({ kind: "working-changes" }, true);
			signal.throwIfAborted();
			return (await own(discovery.materialize({ signal }))).tree;
		}, context.req.raw.signal);
		return context.json(workspaceChanges(root, tree));
	});
	routes.get("/changes/analysis", async (context) => {
		const selection = parseComparisonQuery(context.req.url);
		if (!selection) return context.json(apiError("invalid_request"), 400);
		const result = await analysis.run(async (signal, own) => {
			const discovery = await discoverComparison(selection, true);
			signal.throwIfAborted();
			const { tree, currentByteSize, diagnostics, comparison } = await own(
				discovery.materialize({ signal, characterDeltas: true }),
			);
			const analyzed = await analyze(tree, {
				signal,
				currentByteSize: (node, readSignal) => {
					readSignal.throwIfAborted();
					const entry = tree.nodes.get(node.path);
					if (!entry) return Promise.reject(new Error("Unknown analysis node"));
					return own(currentByteSize(entry, readSignal));
				},
			});
			return { analyzed, diagnostics, comparison };
		}, context.req.raw.signal);
		return context.json(workspaceAnalysis(root, result.analyzed, guidance, result));
	});
	routes.get("/changes/file", async (context) => {
		const query = parseFileQuery(context.req.url);
		if (!query) return context.json(apiError("invalid_request"), 400);
		const result = await fileRequests.run(async (signal, own) => {
			const discovery = await discoverComparison(query.selection, false);
			signal.throwIfAborted();
			return own(discovery.fileDiff({ path: query.path, context: query.context, signal }));
		}, context.req.raw.signal);
		return context.json(workspaceFileDiff(root, result));
	});
	for (const path of ["/workspace", "/changes", "/changes/analysis", "/changes/file"]) {
		routes.all(path, (context) => {
			context.header("Allow", "GET, HEAD");
			return context.json(apiError("method_not_allowed"), 405);
		});
	}
	return routes;
}
