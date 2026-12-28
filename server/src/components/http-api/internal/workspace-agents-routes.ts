import { Hono } from "hono";
import type { CrossWorkspaceAgents, WorkspaceAgentSendResult, WorkspaceAgents } from "../../api-contract/index.ts";
import type {
	CrossWorkspaceAgents as Aggregate,
	WorkspaceAgents as Observation,
	WorkspaceAgentSendResult as SendResult,
	WorkspaceAgentSendInput,
} from "../../workspace-agents/index.ts";
import { readJsonBody } from "./json-body.ts";
import { apiError } from "./wire.ts";

export type WorkspaceAgentsRouteDeps = {
	readCrossWorkspaceAgents: (options: { signal: AbortSignal }) => Promise<Aggregate>;
	readWorkspaceAgents: (options: { signal: AbortSignal }) => Promise<Observation>;
	sendWorkspaceAgentMessage: (
		input: WorkspaceAgentSendInput,
		signal: AbortSignal,
	) => Promise<SendResult | { status: "invalid_input" }>;
};

function parseSendBody(body: string): WorkspaceAgentSendInput | undefined {
	const parsed: unknown = JSON.parse(body);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length !== 3)
		return undefined;
	const { coreId, address, text } = parsed as Record<string, unknown>;
	if (typeof coreId !== "string" || typeof address !== "string" || typeof text !== "string") return undefined;
	return { coreId, address, text };
}

function projectSend(result: SendResult): WorkspaceAgentSendResult {
	const { status } = result;
	if (status === "accepted") return { status, coreId: result.coreId, address: result.address, tabName: result.tabName };
	if (status === "rejected") return { status, reason: result.reason, diagnostic: result.diagnostic };
	return { status, diagnostic: result.diagnostic };
}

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
	routes.all("/workspace/agents/send", async (context) => {
		context.header("Cache-Control", "no-store");
		if (context.req.method !== "POST") {
			context.header("Allow", "POST");
			return context.json(apiError("method_not_allowed"), 405);
		}
		if (new URL(context.req.url).searchParams.size) return context.json(apiError("invalid_request"), 400);
		const input = await readJsonBody(context.req.raw, 512 * 1024, parseSendBody);
		if (!input) return context.json(apiError("invalid_request"), 400);
		const result = await deps.sendWorkspaceAgentMessage(input, context.req.raw.signal);
		if (result.status === "invalid_input") return context.json(apiError("invalid_request"), 400);
		return context.json(projectSend(result));
	});
	return routes;
}
