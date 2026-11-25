import { Hono } from "hono";
import type { ChunkPlanCatalog } from "../../api-contract/index.ts";
import type { ChunkPlanCatalog as Catalog } from "../../chunk-plans/index.ts";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import { apiError } from "./wire.ts";

export type ChunkPlanRouteDeps = {
	inspectCurrentIssue: () => CurrentIssueContext;
	listChunkPlans: (signal: AbortSignal, context: CurrentIssueContext) => Promise<Catalog>;
	catalogRequests: {
		run: <T>(
			work: (signal: AbortSignal, own: <R>(pending: Promise<R>) => Promise<R>) => Promise<T>,
			signal?: AbortSignal,
		) => Promise<T>;
	};
};
export function createChunkPlanRoutes(deps: ChunkPlanRouteDeps) {
	const { listChunkPlans, catalogRequests } = deps;
	const routes = new Hono();
	routes.use("/issues/current/chunk-plans", async (context, next) => {
		context.header("Cache-Control", "no-store");
		await next();
	});
	routes.get("/issues/current/chunk-plans", async (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		const snapshot = await catalogRequests.run(
			(signal, own) => own(listChunkPlans(signal, deps.inspectCurrentIssue())),
			context.req.raw.signal,
		);
		const result: ChunkPlanCatalog = {
			status: snapshot.status,
			issue: snapshot.issue ? { id: snapshot.issue.id, forgeDirectory: snapshot.issue.forgeDirectory } : null,
			stale: snapshot.stale,
			entries: snapshot.entries.map((entry) => ({
				planPath: entry.planPath,
				chunkNumber: entry.chunkNumber,
				name: entry.name,
			})),
			defaultPlanPath: snapshot.defaultPlanPath,
		};
		return context.json(result);
	});
	routes.all("/issues/current/chunk-plans", (context) => {
		context.header("Allow", "GET, HEAD");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
