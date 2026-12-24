import { Hono } from "hono";
import type { WorkspaceAgents } from "../../api-contract/index.ts";
import type { WorkspaceAgents as Observation } from "../../workspace-agents/index.ts";
import { apiError } from "./wire.ts";

export type WorkspaceAgentsRouteDeps = {
	readWorkspaceAgents: (options: { signal: AbortSignal }) => Promise<Observation>;
};

function project(observation: Observation): WorkspaceAgents {
	const { status, observedAt } = observation;
	if (status !== "available") return { status, observedAt, diagnostic: observation.diagnostic };
	return {
		status,
		observedAt,
		coreId: observation.coreId,
		agents: observation.agents.map(({ address, tabId, tabName, kind, state }) => ({
			address,
			tabId,
			tabName,
			kind,
			state,
		})),
	};
}

export function createWorkspaceAgentsRoutes(deps: WorkspaceAgentsRouteDeps) {
	const routes = new Hono();
	const path = "/workspace/agents";
	routes.use(path, async (context, next) => {
		context.header("Cache-Control", "no-store");
		await next();
	});
	routes.get(path, async (context) => {
		if (new URL(context.req.url).searchParams.size) return context.json(apiError("invalid_request"), 400);
		return context.json(project(await deps.readWorkspaceAgents({ signal: context.req.raw.signal })));
	});
	routes.all(path, (context) => {
		context.header("Allow", "GET, HEAD");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
