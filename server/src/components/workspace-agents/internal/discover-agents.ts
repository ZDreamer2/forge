import { isAbsolute } from "node:path";
import { readSpaces, readTabs, type Space } from "./herdr-app-layout.ts";
import type { HerdrSnapshot } from "./herdr-rpc.ts";
import { validId } from "./identity.ts";

export type WorkspaceAgentState = "idle" | "working" | "blocked" | "done" | "error";

export interface WorkspaceAgent {
	readonly address: string;
	readonly tabId: string;
	readonly tabName: string;
	readonly kind: string | null;
	readonly state: WorkspaceAgentState;
}

const diagnostics = {
	core_unavailable: "The local Herdr core is unavailable.",
	metadata_unavailable: "Herdr App space metadata is unavailable or invalid.",
	no_match: "No Herdr App space matches this checkout. Open its folder in Herdr App.",
	ambiguous_match: "Multiple Herdr App spaces match this checkout. Keep one matching space in Herdr App.",
};

export type WorkspaceAgentsUnavailableStatus = keyof typeof diagnostics;

export type Discovery =
	| { readonly status: "available"; readonly coreId: string; readonly agents: readonly WorkspaceAgent[] }
	| { readonly status: WorkspaceAgentsUnavailableStatus; readonly diagnostic: string };

export function unavailable(status: WorkspaceAgentsUnavailableStatus) {
	return { status, diagnostic: diagnostics[status] };
}

function display(value: string | null | undefined) {
	return value
		?.replace(/\p{Cc}/gu, "")
		.trim()
		.slice(0, 128)
		.toWellFormed()
		.trimEnd();
}

export function unavailableStatus(value: unknown): value is WorkspaceAgentsUnavailableStatus {
	return typeof value === "string" && Object.hasOwn(diagnostics, value);
}

export function eligible(state: unknown): state is WorkspaceAgentState {
	return state === "idle" || state === "working" || state === "blocked" || state === "done" || state === "error";
}

function reconcile({ coreId, terminals }: HerdrSnapshot, space: Space): Discovery {
	const tabs = readTabs(space);
	if (!tabs) return unavailable("metadata_unavailable");
	const remaining = new Map(terminals.map((terminal) => [terminal.address, terminal]));
	// Repeated pane references are harmless; conflicting core records have no authoritative order.
	if (remaining.size !== terminals.length) return unavailable("core_unavailable");
	const agents: WorkspaceAgent[] = [];
	for (const [index, tab] of tabs.entries()) {
		const tabName = display(tab.name) || String(index + 1);
		for (const address of tab.addresses) {
			const terminal = remaining.get(address);
			if (address.includes("/") || terminal?.state !== "live") continue;
			const { labels, status } = terminal;
			// A historical report survives the agent's exit back to an ordinary shell.
			if (!status || !eligible(status.state)) continue;
			if ("herdr.space" in labels && labels["herdr.space"] !== space.id) continue;
			if ("herdr.tab" in labels && labels["herdr.tab"] !== tab.id) continue;
			agents.push({ address, tabId: tab.id, tabName, kind: display(status.app) || null, state: status.state });
			remaining.delete(address);
		}
	}
	return { status: "available", coreId, agents };
}

export async function discoverAgents(
	snapshot: HerdrSnapshot,
	root: string,
	realpath: (path: string) => Promise<string>,
	signal?: AbortSignal,
): Promise<Discovery> {
	if (!validId(snapshot.coreId)) return unavailable("core_unavailable");
	const spaces = readSpaces(snapshot.document);
	if (!spaces) return unavailable("metadata_unavailable");
	let match: Space | undefined;
	let uncertain = false;
	for (const space of spaces) {
		const { folder } = space;
		if (!folder || !isAbsolute(folder)) continue;
		try {
			if (folder !== root && (await realpath(folder)) !== root) continue;
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof Error && error.name === "AbortError") throw error;
			const code = error instanceof Error && "code" in error ? error.code : undefined;
			// An unreadable directory might match, but cannot undo two proven matches.
			if (code !== "ENOENT" && code !== "ENOTDIR") uncertain = true;
			continue;
		}
		if (match) return unavailable("ambiguous_match");
		match = space;
	}
	if (uncertain) return unavailable("metadata_unavailable");
	return match ? reconcile(snapshot, match) : unavailable("no_match");
}
