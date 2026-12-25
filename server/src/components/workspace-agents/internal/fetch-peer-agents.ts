import { fetchJson, type JsonFetchDependencies } from "../../../lib/json-fetch/index.ts";
import { eligible, unavailableStatus, type WorkspaceAgent } from "./discover-agents.ts";
import { validId } from "./identity.ts";
import type { WorkspaceAgents } from "./workspace-agents.ts";

export type PeerResult =
	| { readonly status: "available"; readonly observation: WorkspaceAgents; readonly error: null }
	| { readonly status: "unavailable"; readonly observation: null; readonly error: string };

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, limit: number): value is string {
	return (
		typeof value === "string" &&
		value.length <= limit &&
		!!value.trim() &&
		!/\p{Cc}/u.test(value) &&
		value.isWellFormed()
	);
}

function parseObservation(value: unknown): WorkspaceAgents | null {
	if (!record(value)) return null;
	const { status, observedAt, diagnostic, coreId } = value;
	if (typeof observedAt !== "string" || new Date(observedAt).toJSON() !== observedAt) return null;
	if (unavailableStatus(status)) return text(diagnostic, 320) ? { status, observedAt, diagnostic } : null;
	if (status !== "available" || !validId(coreId) || !Array.isArray(value.agents) || value.agents.length > 1024)
		return null;
	const agents: WorkspaceAgent[] = [];
	const seen = new Set<string>();
	for (const agent of value.agents) {
		if (!record(agent)) return null;
		const { address, tabId, tabName, kind, state } = agent;
		if (!validId(address) || address.includes("/") || seen.has(address) || !validId(tabId)) return null;
		if (!text(tabName, 128) || (kind !== null && !text(kind, 128)) || !eligible(state)) return null;
		seen.add(address);
		agents.push({ address, tabId, tabName, kind, state });
	}
	return { status, observedAt, coreId, agents };
}

const errors = {
	invalid_url: "Invalid peer URL",
	aborted: "Peer agent request aborted",
	timeout: "Peer agent request timed out",
	http_status: "Peer agent endpoint returned an unsuccessful status",
	media_type: "Peer agent response is not JSON",
	empty_body: "Peer agent response is empty",
	too_large: "Peer agent response exceeds 256 KiB",
	invalid_json: "Peer agent response contains invalid JSON",
	network: "Peer agent request failed",
};

export async function fetchPeerAgents(
	base: string,
	signal: AbortSignal,
	deps: JsonFetchDependencies,
): Promise<PeerResult> {
	// Allow the peer's 3 s scan to return a meaningful core_unavailable observation.
	const result = await fetchJson(
		{ url: "api/workspace/agents", base, signal, timeoutMs: 4_000, maxBytes: 256 * 1024 },
		deps,
	);
	if (!result.ok) return { status: "unavailable", observation: null, error: errors[result.reason] };
	const observation = parseObservation(result.value);
	return observation
		? { status: "available", observation, error: null }
		: { status: "unavailable", observation: null, error: "Incompatible peer agent response" };
}
