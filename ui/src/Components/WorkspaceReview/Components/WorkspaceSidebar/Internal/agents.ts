import type { WorkspaceAgent, WorkspaceAgentState, WorkspaceAgents } from "@forge/api-contract";
import type { useServerHubSelection } from "../Lib/ServerHubData/ServerHubData";
import type { useWorkspaceAgents } from "../Lib/WorkspaceAgentsData/WorkspaceAgentsData";
import { baseUrl } from "./destination";

export const activity = {
	blocked: { priority: 0, mark: "!", label: "Needs input" },
	error: { priority: 1, mark: "×", label: "Error" },
	done: { priority: 2, mark: "✓", label: "Done" },
	working: { priority: 3, mark: "◔", label: "Working" },
	idle: { priority: 4, mark: "○", label: "Idle" },
} satisfies Record<WorkspaceAgentState, { priority: number; mark: string; label: string }>;

type Observation = WorkspaceAgents | string | undefined;
type AgentRow = WorkspaceAgent & { key: string; workspace: string };

export function workspaceActivity(observation: Observation) {
	if (observation === undefined) return;
	if (typeof observation === "string" || observation.status !== "available") {
		return { state: "unavailable", mark: "?", label: "Agent discovery unavailable" };
	}
	let top: WorkspaceAgentState | undefined;
	for (const { state } of observation.agents) {
		if (!top || activity[state].priority < activity[top].priority) top = state;
	}
	return top
		? { state: top, mark: activity[top].mark, label: `Agents: ${activity[top].label}` }
		: { state: "empty", mark: "", label: "No agents" };
}

export function sidebarAgents(
	agents: ReturnType<typeof useWorkspaceAgents>,
	inspection: ReturnType<typeof useServerHubSelection>,
	currentUrl: string,
	workspaceName: string,
) {
	const servers = agents.servers ?? [];
	const byId = new Map(servers.map((server) => [server.id, server]));
	function matchingServer(id: string, url: string) {
		const server = byId.get(id);
		return server && baseUrl(server.url) === baseUrl(url) ? server : undefined;
	}
	// Both lists must use the live observation for every self alias, even during peer fan-out.
	function lookup(url: string, id?: string): Observation {
		if (baseUrl(url) === currentUrl) return agents.current;
		const server = id === undefined ? undefined : matchingServer(id, url);
		return server?.status === "unavailable" ? server.error : server?.observation;
	}

	const rows = new Map<string, AgentRow>();
	const failures: { url: string; workspace: string; diagnostic: string }[] = [];
	const seen = new Set<string>();
	function collect(workspace: string, url: string, id?: string) {
		const key = baseUrl(url);
		if (seen.has(key)) return;
		seen.add(key);
		const observation = lookup(url, id);
		if (observation === undefined) return;
		if (typeof observation === "string" || observation.status !== "available") {
			failures.push({
				url: key,
				workspace,
				diagnostic: typeof observation === "string" ? observation : observation.diagnostic,
			});
			return;
		}
		for (const agent of observation.agents) {
			const identity = `${observation.coreId}\0${agent.address}`;
			// A peer may also serve this checkout. Keep its first position and label, but
			// don't let a retained peer snapshot mask live local changes to the same terminal.
			const existing = rows.get(identity);
			if (!existing || key === currentUrl) {
				rows.set(identity, { ...agent, workspace: existing?.workspace ?? workspace, key: identity });
			}
		}
	}
	if (!servers.some(({ url }) => baseUrl(url) === currentUrl)) collect(workspaceName, currentUrl);
	for (const { id, name, url } of servers) collect(name, url, id);

	let emptyMessage: string | undefined;
	if (!rows.size && !failures.length && !agents.notice) {
		if (agents.localPending || agents.crossPending || inspection.isPending) emptyMessage = "Loading agents…";
		else if (
			(agents.servers === null && inspection.data?.source.status !== "unconfigured") ||
			inspection.data?.servers?.some(({ id, url }) => !matchingServer(id, url))
		)
			emptyMessage = "Agent coverage incomplete";
		else emptyMessage = "No active agents";
	}
	return {
		lookup,
		rows: [...rows.values()].sort((a, b) => activity[a.state].priority - activity[b.state].priority),
		failures,
		emptyMessage,
	};
}
