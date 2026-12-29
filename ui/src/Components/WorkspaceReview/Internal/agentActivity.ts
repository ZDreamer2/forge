import type { WorkspaceAgentState } from "@forge/api-contract";

export const activity = {
	blocked: { priority: 0, mark: "!", label: "Needs input" },
	error: { priority: 1, mark: "×", label: "Error" },
	done: { priority: 2, mark: "✓", label: "Done" },
	working: { priority: 3, mark: "◔", label: "Working" },
	idle: { priority: 4, mark: "○", label: "Idle" },
} satisfies Record<WorkspaceAgentState, { priority: number; mark: string; label: string }>;
