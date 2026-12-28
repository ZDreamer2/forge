import { discoverAgents, unavailable, type WorkspaceAgentsUnavailableStatus } from "./discover-agents.ts";
import type { sendHerdrCore } from "./herdr-rpc.ts";
import { validId } from "./identity.ts";

export interface WorkspaceAgentSendInput {
	readonly coreId: string;
	readonly address: string;
	readonly text: string;
}

const diagnostics = {
	recipient_unavailable: "The selected agent is no longer available in this workspace.",
	blocked: "The selected agent is blocked. Resolve the prompt in Herdr before sending.",
	refused: "The local Herdr core refused the message.",
};

export type WorkspaceAgentSendRejectionReason = WorkspaceAgentsUnavailableStatus | keyof typeof diagnostics;
export type WorkspaceAgentSendResult =
	| { readonly status: "accepted"; readonly coreId: string; readonly address: string; readonly tabName: string }
	| { readonly status: "rejected"; readonly reason: WorkspaceAgentSendRejectionReason; readonly diagnostic: string }
	| { readonly status: "uncertain"; readonly diagnostic: string };

function rejected(reason: WorkspaceAgentSendRejectionReason): WorkspaceAgentSendResult {
	const diagnostic =
		reason === "recipient_unavailable" || reason === "blocked" || reason === "refused"
			? diagnostics[reason]
			: unavailable(reason).diagnostic;
	return { status: "rejected", reason, diagnostic };
}

const uncertain = {
	status: "uncertain",
	diagnostic: "Delivery is uncertain. Check the terminal before resending.",
} as const;

interface Deps {
	root: string;
	endpoint: (signal: AbortSignal) => Promise<string>;
	realpath: (path: string, signal: AbortSignal) => Promise<string>;
	sendCore: typeof sendHerdrCore;
}

export async function sendAgentMessage(
	deps: Deps,
	input: WorkspaceAgentSendInput,
	caller: AbortSignal,
	shutdown: AbortSignal,
): Promise<WorkspaceAgentSendResult | { status: "invalid_input" }> {
	function checkCancellation() {
		shutdown.throwIfAborted();
		if (caller.aborted) throw new DOMException("Request cancelled", "AbortError");
	}
	checkCancellation();
	const { coreId, address, text } = input;
	if (
		!validId(coreId) ||
		!validId(address) ||
		address.includes("/") ||
		typeof text !== "string" ||
		!text.trim() ||
		!text.isWellFormed() ||
		text.includes("\0") ||
		Buffer.byteLength(text) > 256 * 1024
	) {
		return { status: "invalid_input" };
	}

	const deadline = new AbortController();
	const signal = AbortSignal.any([caller, shutdown, deadline.signal]);
	const expire = () => deadline.abort();
	let timer = setTimeout(expire, 3000);
	let dispatched = false;
	let tabName: string | undefined;
	let reason: WorkspaceAgentSendRejectionReason = "recipient_unavailable";
	try {
		const path = await deps.endpoint(signal);
		signal.throwIfAborted();
		const outcome = await deps.sendCore(
			path,
			signal,
			input,
			async (snapshot, connected) => {
				const discovery = await discoverAgents(
					snapshot,
					deps.root,
					(path) => deps.realpath(path, connected),
					connected,
				);
				if (discovery.status !== "available") {
					reason = discovery.status;
					return false;
				}
				tabName = discovery.agents.find((agent) => agent.address === address)?.tabName;
				return tabName !== undefined;
			},
			() => {
				// Herdr can hold a paste for 60 s of unfinished input, then probe for a started turn.
				clearTimeout(timer);
				timer = setTimeout(expire, 75_000);
				dispatched = true;
			},
		);
		signal.throwIfAborted();
		if (outcome === "accepted")
			return tabName === undefined ? uncertain : { status: "accepted", coreId, address, tabName };
		if (outcome === "uncertain") return uncertain;
		return rejected(outcome === "ineligible" ? reason : outcome);
	} catch {
		checkCancellation();
		return dispatched ? uncertain : rejected("core_unavailable");
	} finally {
		clearTimeout(timer);
	}
}
