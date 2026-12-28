export { type CrossWorkspaceAgents, createCrossWorkspaceAgents } from "./internal/cross-workspace-agents.ts";
export type { HerdrCoreConfig } from "./internal/herdr-endpoint.ts";
export type {
	WorkspaceAgentSendInput,
	WorkspaceAgentSendRejectionReason,
	WorkspaceAgentSendResult,
} from "./internal/send-agent-message.ts";
export { createWorkspaceAgents, type WorkspaceAgents } from "./internal/workspace-agents.ts";
