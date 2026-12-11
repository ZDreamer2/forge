import { Hono } from "hono";
import type { GitCommitsSelection, GitLabMrSelection, WorkspaceGuidance } from "../../api-contract/index.ts";
import {
	type ComparisonSelection,
	ComparisonUnavailableError,
	type DiscoveredComparison,
	GitLabMrError,
	HistoricalComparisonError,
	InvalidComparisonSelectionError,
	LocalGitComparisonError,
	SourceForbiddenError,
} from "../../comparison/index.ts";
import type { AnalysisNode, AnalysisResult } from "../../tree-analysis/index.ts";
import type { RepositoryResolution } from "../../workspace-repositories/index.ts";
import type { WorkspaceTree } from "../../workspace-tree/index.ts";
import { parseComparisonQuery } from "./comparison-query.ts";
import { parseFileContentQuery, parseFileQuery } from "./file-query.ts";
import { workspaceFileContent, workspaceFileDiff } from "./file-wire.ts";
import { apiError, workspaceAnalysis, workspaceChanges, workspaceIdentity } from "./wire.ts";

export type WorkspaceRouteDeps = {
	guidance: WorkspaceGuidance;
	fileRequests: WorkspaceRouteDeps["analysis"];
	root: string;
	name: string;
	repositories: readonly RepositoryResolution[];
	discoverComparison: (selection: ComparisonSelection, refresh?: boolean) => Promise<DiscoveredComparison>;
	resolveGitLabMr?: (url: string, signal: AbortSignal) => Promise<Extract<ComparisonSelection, { kind: "gitlab-mr" }>>;
	resolveGitCommit?: (
		url: string,
		signal: AbortSignal,
	) => Promise<Extract<ComparisonSelection, { kind: "git-commits"; mode: "single" }>>;
	changesRequests: WorkspaceRouteDeps["analysis"];
	analysis: {
		run: <T>(
			work: (signal: AbortSignal, own: <R>(pending: Promise<R>) => Promise<R>) => Promise<T>,
			signal?: AbortSignal,
			timeoutReason?: Error,
		) => Promise<T>;
	};
	analyze: (
		tree: WorkspaceTree,
		options: { signal: AbortSignal; currentByteSize: (node: AnalysisNode, signal: AbortSignal) => Promise<number> },
	) => Promise<AnalysisResult>;
};

function comparisonTimeout(selection: ComparisonSelection): HistoricalComparisonError | undefined {
	if (selection.kind === "gitlab-mr") return new GitLabMrError("GitLab merge request request timed out");
	if (selection.kind === "git-commits") return new LocalGitComparisonError("Local Git comparison request timed out");
}

export function createWorkspaceRoutes({
	guidance,
	root,
	name,
	repositories,
	discoverComparison,
	resolveGitLabMr,
	resolveGitCommit,
	changesRequests,
	analysis,
	analyze,
	fileRequests,
}: WorkspaceRouteDeps) {
	const identity = workspaceIdentity(root, name, repositories);
	const routes = new Hono();
	routes.onError((error, context) => {
		if (error instanceof SourceForbiddenError) return context.json(apiError("forbidden"), 403);
		if (error instanceof HistoricalComparisonError) return context.json(apiError("comparison_unavailable"), 503);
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
		const result = await analysis.run(
			async (signal, own) => {
				const discovery = await discoverComparison(selection, true);
				signal.throwIfAborted();
				const { tree, currentByteSize, diagnostics, comparison } = await own(
					discovery.materialize({ signal, markdownBytes: true }),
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
			},
			context.req.raw.signal,
			comparisonTimeout(selection),
		);
		return context.json(workspaceAnalysis(root, result.analyzed, guidance, result));
	});
	routes.get("/changes/file", async (context) => {
		const query = parseFileQuery(context.req.url);
		if (!query) return context.json(apiError("invalid_request"), 400);
		const result = await fileRequests.run(
			async (signal, own) => {
				const discovery = await discoverComparison(query.selection, false);
				signal.throwIfAborted();
				return own(discovery.fileDiff({ path: query.path, context: query.context, signal }));
			},
			context.req.raw.signal,
			comparisonTimeout(query.selection),
		);
		return context.json(workspaceFileDiff(root, result));
	});
	routes.get("/changes/file/content", async (context) => {
		const query = parseFileContentQuery(context.req.url);
		if (!query) return context.json(apiError("invalid_request"), 400);
		const result = await fileRequests.run(
			async (signal, own) => {
				const discovery = await discoverComparison(query.selection, false);
				signal.throwIfAborted();
				return own(discovery.fileContent({ path: query.path, signal }));
			},
			context.req.raw.signal,
			comparisonTimeout(query.selection),
		);
		return context.json(workspaceFileContent(root, result));
	});
	routes.get("/changes/gitlab-mr/resolve", async (context) => {
		context.header("Cache-Control", "no-store");
		const query = new URL(context.req.url).searchParams;
		const url = query.get("url");
		if (query.size !== 1 || !url) return context.json(apiError("invalid_request"), 400);
		if (!resolveGitLabMr) return context.json(apiError("comparison_unavailable"), 503);
		const { kind, repository, iid } = await resolveGitLabMr(url, context.req.raw.signal);
		return context.json({ kind, repository, iid } satisfies GitLabMrSelection);
	});
	routes.get("/changes/git-commits/resolve", async (context) => {
		context.header("Cache-Control", "no-store");
		const query = new URL(context.req.url).searchParams;
		const url = query.get("url");
		if (query.size !== 1 || !url) return context.json(apiError("invalid_request"), 400);
		if (!resolveGitCommit) return context.json(apiError("comparison_unavailable"), 503);
		const { kind, repository, mode, commit } = await resolveGitCommit(url, context.req.raw.signal);
		return context.json({ kind, repository, mode, commit } satisfies GitCommitsSelection);
	});
	for (const path of [
		"/workspace",
		"/changes",
		"/changes/analysis",
		"/changes/file",
		"/changes/file/content",
		"/changes/gitlab-mr/resolve",
		"/changes/git-commits/resolve",
	]) {
		routes.all(path, (context) => {
			context.header("Allow", "GET, HEAD");
			return context.json(apiError("method_not_allowed"), 405);
		});
	}
	return routes;
}
