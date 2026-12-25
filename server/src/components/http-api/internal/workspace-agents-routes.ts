import { Hono } from "hono";
import type { CrossWorkspaceAgents, WorkspaceAgents } from "../../api-contract/index.ts";
import type {
	CrossWorkspaceAgents as Aggregate,
	WorkspaceAgents as Observation,
} from "../../workspace-agents/index.ts";
import { apiError } from "./wire.ts";

export type WorkspaceAgentsRouteDeps = {
	readCrossWorkspaceAgents: (options: { signal: AbortSignal }) => Promise<Aggregate>;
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

function projectAggregate({ current, servers }: Aggregate): CrossWorkspaceAgents {
	return {
		current: project(current),
		servers:
			servers?.map(({ id, name, url, status, observation, error }) =>
				status === "available"
					? { id, name, url, status, observation: project(observation), error: null }
					: { id, name, url, status, observation: null, error },
			) ?? null,
	};
}

export function createWorkspaceAgentsRoutes(deps: WorkspaceAgentsRouteDeps) {
	const routes = new Hono();
	function mount(path: string, read: (signal: AbortSignal) => Promise<WorkspaceAgents | CrossWorkspaceAgents>) {
		routes.use(path, async (context, next) => {
			context.header("Cache-Control", "no-store");
			await next();
		});
		routes.get(path, async (context) => {
			if (new URL(context.req.url).searchParams.size) return context.json(apiError("invalid_request"), 400);
			return context.json(await read(context.req.raw.signal));
		});
		routes.all(path, (context) => {
			context.header("Allow", "GET, HEAD");
			return context.json(apiError("method_not_allowed"), 405);
		});
	}
	mount("/workspace/agents", async (signal) => project(await deps.readWorkspaceAgents({ signal })));
	mount("/workspaces/agents", async (signal) => projectAggregate(await deps.readCrossWorkspaceAgents({ signal })));
	return routes;
}
