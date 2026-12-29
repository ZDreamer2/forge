import type {
	CrossWorkspaceAgents,
	WorkspaceAgentSendInput,
	WorkspaceAgentSendRejectionReason,
	WorkspaceAgentSendResult,
	WorkspaceAgents,
} from "@forge/api-contract";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { read, readPolicy } from "../../Internal/readPolicy";

function localOptions() {
	return queryOptions({
		...readPolicy,
		queryKey: ["workspace-agents", "local"],
		queryFn: ({ signal }) => read<WorkspaceAgents>("/api/workspace/agents", signal),
		refetchInterval: 2_000,
		refetchIntervalInBackground: false,
	});
}

function crossOptions() {
	return queryOptions({
		...readPolicy,
		queryKey: ["workspace-agents", "cross"],
		queryFn: ({ signal }) => read<CrossWorkspaceAgents>("/api/workspaces/agents", signal),
		refetchInterval: 5_000,
		refetchIntervalInBackground: false,
	});
}

function latest(local: WorkspaceAgents | undefined, cross: WorkspaceAgents | undefined) {
	// Peer discovery can delay delivery across several local polls. Ties and invalid dates favor local.
	if (!local) return cross;
	return cross && Date.parse(cross.observedAt) > Date.parse(local.observedAt) ? cross : local;
}

export function useWorkspaceAgents() {
	const local = useQuery(localOptions());
	const cross = useQuery(crossOptions());
	const current = latest(local.data, cross.data?.current);
	let notice: string | null = null;
	if (cross.isError && local.isError) {
		notice = current ? "Agent activity may be stale" : "Agent activity unavailable";
	} else if (cross.isError) {
		notice = "Peer agents unavailable";
	}
	return {
		current,
		servers: cross.data?.servers,
		localPending: local.isPending,
		crossPending: cross.isPending,
		notice,
	};
}

// WorkspaceNavigationScope owns both polling intervals, even while the dialog is open.
export function useLocalWorkspaceAgents() {
	const local = useQuery({ ...localOptions(), enabled: false, refetchInterval: false });
	const cross = useQuery({ ...crossOptions(), enabled: false, refetchInterval: false });
	const observation = latest(local.data, cross.data?.current);
	const unavailable = local.isError && cross.isError;
	return {
		observation,
		pending: !observation && (local.isPending || cross.isPending),
		failed: !observation && unavailable,
		stale: !!observation && unavailable,
	};
}

const rejectionReasons = new Set<string>([
	"core_unavailable",
	"metadata_unavailable",
	"no_match",
	"ambiguous_match",
	"recipient_unavailable",
	"blocked",
	"refused",
] satisfies WorkspaceAgentSendRejectionReason[]);

function isReason(value: unknown): value is WorkspaceAgentSendRejectionReason {
	return typeof value === "string" && rejectionReasons.has(value);
}

const uncertain = {
	status: "uncertain",
	diagnostic: "Delivery is uncertain. Check the terminal before resending.",
} as const;

export async function sendWorkspaceAgentMessage({
	coreId,
	address,
	text,
}: WorkspaceAgentSendInput): Promise<WorkspaceAgentSendResult> {
	// A deferred paste can outlive the initiating view. Never abort or replay the POST.
	try {
		const response = await fetch(new URL("/api/workspace/agents/send", window.location.href), {
			method: "POST",
			redirect: "error",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ coreId, address, text }),
		});
		if ([400, 403, 404, 405].includes(response.status)) {
			return { status: "rejected", reason: "refused", diagnostic: `Message refused (HTTP ${response.status}).` };
		}
		if (response.status !== 200) return uncertain;
		const body: unknown = await response.json();
		if (!body || typeof body !== "object" || !("status" in body)) return uncertain;
		if (
			body.status === "accepted" &&
			"coreId" in body &&
			body.coreId === coreId &&
			"address" in body &&
			body.address === address &&
			"tabName" in body &&
			typeof body.tabName === "string" &&
			body.tabName.trim()
		) {
			return { status: "accepted", coreId, address, tabName: body.tabName };
		}
		if (!("diagnostic" in body) || typeof body.diagnostic !== "string" || !body.diagnostic.trim()) return uncertain;
		if (body.status === "rejected" && "reason" in body && isReason(body.reason)) {
			return { status: "rejected", reason: body.reason, diagnostic: body.diagnostic };
		}
		if (body.status === "uncertain") return { status: "uncertain", diagnostic: body.diagnostic };
		return uncertain;
	} catch {
		return uncertain;
	}
}
