import { Hono } from "hono";
import type { WorkspaceSummaries, WorkspaceSummary, WorkspaceSummaryEntry } from "../../api-contract/index.ts";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import type { WorkspaceSummaries as Observations, OutgoingCommits } from "../../workspace-summary/index.ts";
import { apiError, issueContext } from "./wire.ts";

type Options = { refresh: boolean; signal: AbortSignal };
export type WorkspaceSummaryRouteDeps = {
	inspectCurrentIssue: () => CurrentIssueContext;
	readOutgoingCommits: (options: Options) => Promise<OutgoingCommits>;
	readWorkspaceSummaries: (options: Options) => Promise<Observations>;
};

function summary({ currentIssue, outgoingCommits }: Observations["current"]): WorkspaceSummary {
	const { observedAt, max, repositories } = outgoingCommits;
	return {
		currentIssue: issueContext(currentIssue),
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
}

function summaries({ current, servers }: Observations): WorkspaceSummaries {
	return {
		current: summary(current),
		servers:
			servers?.map(
				({ id, name, url, status, summary: value, error }): WorkspaceSummaryEntry =>
					status === "available"
						? { id, name, url, status, summary: summary(value), error: null }
						: { id, name, url, status, summary: null, error },
			) ?? null,
	};
}

export function createWorkspaceSummaryRoutes(deps: WorkspaceSummaryRouteDeps) {
	const routes = new Hono();
	for (const path of ["/workspace/summary", "/workspaces/summaries"]) {
		routes.use(path, async (context, next) => {
			context.header("Cache-Control", "no-store");
			await next();
		});
		routes.get(path, async (context) => {
			const query = new URL(context.req.url).searchParams;
			const refresh = query.size === 1 && query.get("refresh") === "1";
			if (query.size !== 0 && !refresh) return context.json(apiError("invalid_request"), 400);
			const options = { refresh, signal: context.req.raw.signal };
			if (path === "/workspaces/summaries") return context.json(summaries(await deps.readWorkspaceSummaries(options)));
			const outgoingCommits = await deps.readOutgoingCommits(options);
			// Issue selection can change while the Git observation is queued or running.
			return context.json(summary({ currentIssue: deps.inspectCurrentIssue(), outgoingCommits }));
		});
		routes.all(path, (context) => {
			context.header("Allow", "GET, HEAD");
			return context.json(apiError("method_not_allowed"), 405);
		});
	}
	return routes;
}
