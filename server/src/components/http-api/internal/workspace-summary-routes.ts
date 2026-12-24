import { Hono } from "hono";
import type { WorkspaceSummary } from "../../api-contract/index.ts";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import type { OutgoingCommits } from "../../workspace-summary/index.ts";
import { apiError, issueContext } from "./wire.ts";

export type WorkspaceSummaryRouteDeps = {
	inspectCurrentIssue: () => CurrentIssueContext;
	readOutgoingCommits: (options: { refresh: boolean; signal: AbortSignal }) => Promise<OutgoingCommits>;
};

export function createWorkspaceSummaryRoutes({ inspectCurrentIssue, readOutgoingCommits }: WorkspaceSummaryRouteDeps) {
	const routes = new Hono();
	const path = "/workspace/summary";
	routes.use(path, async (context, next) => {
		context.header("Cache-Control", "no-store");
		await next();
	});
	routes.get(path, async (context) => {
		const query = new URL(context.req.url).searchParams;
		const refresh = query.size === 1 && query.get("refresh") === "1";
		if (query.size !== 0 && !refresh) return context.json(apiError("invalid_request"), 400);
		const { observedAt, max, repositories } = await readOutgoingCommits({ refresh, signal: context.req.raw.signal });
		// Issue selection can change while the Git observation is queued or running.
		const summary: WorkspaceSummary = {
			currentIssue: issueContext(inspectCurrentIssue()),
			outgoingCommits: {
				observedAt,
				max,
				repositories: repositories.map((repo) =>
					repo.status === "available"
						? { path: repo.path, status: repo.status, count: repo.count, base: repo.base }
						: { path: repo.path, status: repo.status, reason: repo.reason },
				),
			},
		};
		return context.json(summary);
	});
	routes.all(path, (context) => {
		context.header("Allow", "GET, HEAD");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
