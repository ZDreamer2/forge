import type { FileSide as WireSide, WorkspaceChanges, WorkspaceFileDiff } from "../../api-contract/index.ts";
import type { FileDiffResult, FileSide } from "../../comparison/index.ts";
import { codebaseDefinition } from "./codebase-definition.ts";
import { gitLabMrIdentity } from "./wire.ts";

function createFileMapping(root: string) {
	const definitions = new Map<string, WorkspaceChanges["codebases"][string]>();
	return {
		side(value: FileSide): WireSide {
			const { codebase, ...metadata } = value;
			if (!codebase) return metadata;
			const { rootKey, definition } = codebaseDefinition(root, codebase);
			definitions.set(rootKey, definition);
			return { ...metadata, codebase: rootKey };
		},
		definitions: () => Object.fromEntries(definitions),
	};
}

export function workspaceFileDiff(root: string, result: FileDiffResult): WorkspaceFileDiff {
	const { comparison, ...file } = result;
	const identity = comparison?.kind === "gitlab-mr" ? { comparison: gitLabMrIdentity(comparison) } : {};
	const mapping = createFileMapping(root);
	if (file.kind === "not_changed" || file.kind === "unavailable") return { ...file, ...identity, codebases: {} };
	const base = mapping.side(file.base);
	const current = mapping.side(file.current);
	return { ...file, ...identity, base, current, codebases: mapping.definitions() };
}
