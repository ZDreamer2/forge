import type {
	AnalysisWireNode,
	ConfigurationReload,
	CrossWorkspaceAgents,
	CurrentIssueContext,
	ServerHubSelection,
	WorkspaceAgent,
	WorkspaceAnalysis,
	WorkspaceFileContent,
	WorkspaceFileDiff,
	WorkspaceSummaries,
} from "@forge/api-contract";
import type { FileContents, FileDiffMetadata } from "@pierre/diffs";
import { http } from "msw";

/** Only declared changed paths are served; unexpected requests remain diagnostics. */
export function fileHandler(analysis: WorkspaceAnalysis) {
	return http.get("http://localhost/api/changes/file", ({ request }) => {
		const query = new URL(request.url).searchParams;
		const path = query.get("path");
		const node = path === null ? undefined : analysis.nodes[path];
		if (!node?.kind) throw new Error(`Unexpected file request: ${request.url}`);
		return Response.json(fileObservation(node, analysis, query.get("context") === "all" ? "all" : 3));
	});
}

export function fileObservation(
	node: AnalysisWireNode,
	analysis: WorkspaceAnalysis,
	context: 3 | "all" = 3,
): WorkspaceFileDiff {
	if (!node.kind) throw new Error(`Not a changed entry: ${node.path}`);
	const side = (name: "base" | "current") => {
		const source = node[name];
		return {
			path: source?.path ?? (name === "base" ? (node.from ?? node.path) : node.path),
			kind: source?.kind ?? "file",
			mode: source?.kind === "directory" ? "040000" : source?.kind === "symlink" ? "120000" : "100644",
			present: source?.kind !== "directory" && (name === "base" ? node.kind !== "added" : node.kind !== "deleted"),
			...(source?.codebase === undefined ? {} : { codebase: source.codebase }),
		};
	};
	const common = {
		path: node.path,
		repo: node.repo ?? ".",
		changeKind: node.kind,
		...(node.from === undefined ? {} : { from: node.from }),
		baseline: { kind: "commit" as const, oid: "fixture-baseline" },
		context,
		codebases: analysis.codebases,
		base: side("base"),
		current: side("current"),
		statistics: node.statistics ?? { added: 1, removed: 1, binary: false },
	};
	if (common.statistics.binary) return { ...common, kind: "unsupported", reason: "binary" };
	if (common.statistics.added === 0 && common.statistics.removed === 0) return { ...common, kind: "metadata_only" };
	const removed = common.base.present ? Math.max(common.statistics.removed, 0) : 0;
	const added = common.current.present ? Math.max(common.statistics.added, 0) : 0;
	if (removed === 0 && added === 0) return { ...common, kind: "metadata_only" };
	const deletions = Array.from({ length: removed }, (_, index) => `-old ${node.path} ${index}\n`).join("");
	const additions = Array.from({ length: added }, (_, index) => `+new ${node.path} ${index}\n`).join("");
	return {
		...common,
		kind: "text",
		patch: `diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -${removed ? 1 : 0},${removed} +${added ? 1 : 0},${added} @@\n${deletions}${additions}`,
	};
}

export function fileContentHandler(analysis: WorkspaceAnalysis, contents?: Record<string, string>) {
	return http.get("http://localhost/api/changes/file/content", ({ request }) => {
		const query = new URL(request.url).searchParams;
		const path = query.get("path");
		const node = path === null ? undefined : analysis.nodes[path];
		if (!node?.kind) throw new Error(`Unexpected file content request: ${request.url}`);
		return Response.json(fileContentObservation(node, analysis, contents?.[node.path]));
	});
}

export function fileContentObservation(
	node: AnalysisWireNode,
	analysis: WorkspaceAnalysis,
	text?: string,
): WorkspaceFileContent {
	if (!node.kind) throw new Error(`Not a changed entry: ${node.path}`);
	const side = (name: "base" | "current") => {
		const source = node[name];
		return {
			path: source?.path ?? (name === "base" ? (node.from ?? node.path) : node.path),
			kind: source?.kind ?? "file",
			mode: source?.kind === "directory" ? "040000" : source?.kind === "symlink" ? "120000" : "100644",
			present: source?.kind !== "directory" && (name === "base" ? node.kind !== "added" : node.kind !== "deleted"),
			...(source?.codebase === undefined ? {} : { codebase: source.codebase }),
		};
	};
	const common = {
		path: node.path,
		repo: node.repo ?? ".",
		changeKind: node.kind,
		...(node.from === undefined ? {} : { from: node.from }),
		baseline: { kind: "commit" as const, oid: "fixture-baseline" },
		codebases: analysis.codebases,
		base: side("base"),
		current: side("current"),
		statistics: node.statistics ?? { added: 1, removed: 1, binary: false },
	};
	if (common.statistics.binary) return { ...common, kind: "unsupported", reason: "binary" };
	const targetSide: "base" | "current" = node.kind === "deleted" ? "base" : "current";
	return {
		...common,
		kind: "text",
		side: targetSide,
		content: text ?? `content of ${node.path}\n`,
	};
}

/** Layout and highlighting are exercised by the installed Chromium verifier. */
export function codeHighlightBoundary() {
	return { highlightCodeTokens: async () => null };
}

export function rendererBoundary() {
	type Side = "base" | "current";
	type OnComment = (side: Side, line: number) => void;
	type Target = { containerWrapper: HTMLElement; lineAnnotations?: readonly unknown[] };
	const label = (side: Side, line: number) => `Comment on ${side === "base" ? "Before " : ""}L${line}`;

	function surface(onComment?: OnComment) {
		// Repaint only the mock view; React owns the sibling portal host's children.
		const view = document.createElement("div");
		let host: HTMLElement | undefined;
		return {
			paint(wrapper: HTMLElement, name: string, text: string, lines: Partial<Record<Side, number | undefined>>) {
				if (!host) {
					host = document.createElement("div");
					wrapper.replaceChildren(view, host);
				}
				const content = document.createElement("pre");
				content.setAttribute("aria-label", name);
				content.textContent = text;
				view.replaceChildren(content);
				for (const side of ["base", "current"] as const) {
					const line = lines[side];
					if (!onComment || line === undefined) continue;
					const button = document.createElement("button");
					button.type = "button";
					button.setAttribute("aria-label", label(side, line));
					button.addEventListener("click", () => onComment(side, line));
					view.append(button);
				}
				return view;
			},
			getContainer: () => host,
			revealLineForSide() {},
			scrollToLine() {},
			focusLine(side: Side, line: number) {
				view.querySelector<HTMLButtonElement>(`button[aria-label="${label(side, line)}"]`)?.focus();
			},
			cleanUp() {
				view.remove();
				host?.remove();
				host = undefined;
			},
		};
	}

	return {
		prepareHighlight: async () => {},
		createRenderer: (
			_options?: unknown,
			_fail?: (error: unknown) => void,
			onRequestContext?: () => void,
			expandable = false,
			onComment?: OnComment,
		) => {
			const { paint, ...renderer } = surface(onComment);
			return {
				...renderer,
				render({ fileDiff, containerWrapper }: Target & { fileDiff: FileDiffMetadata }) {
					const text = fileDiff.deletionLines.join("") + fileDiff.additionLines.join("");
					const view = paint(containerWrapper, "Rendered diff text", text, {
						base: fileDiff.hunks.find((hunk) => hunk.deletionCount > 0)?.deletionStart,
						current: fileDiff.hunks.find((hunk) => hunk.additionCount > 0)?.additionStart,
					});
					if (fileDiff.isPartial && expandable) {
						const button = document.createElement("button");
						button.type = "button";
						button.dataset.expandButton = "";
						button.textContent = "Expand omitted context";
						button.addEventListener("click", () => onRequestContext?.());
						view.prepend(button);
					}
					return true;
				},
				setPresentation(_nextOptions: unknown, nextExpandable: boolean) {
					expandable = nextExpandable;
				},
				resetExpansion() {},
			};
		},
		createFileRenderer: (
			_options?: unknown,
			_fail?: (error: unknown) => void,
			onComment?: OnComment,
			side: Side = "current",
		) => {
			const { paint, ...renderer } = surface(onComment);
			return {
				...renderer,
				render({ file, containerWrapper }: Target & { file: FileContents }) {
					paint(containerWrapper, "Rendered file text", file.contents, { [side]: 1 });
					return true;
				},
				setOptions() {},
				rerender() {},
			};
		},
	};
}

export function noChunkPlansHandler() {
	return http.get("http://localhost/api/issues/current/chunk-plans", () =>
		Response.json({ status: "none", issue: null, stale: false, entries: [], defaultPlanPath: null }),
	);
}

/** Unrelated review scenarios explicitly opt out of issue context and reload effects. */
export function noCurrentIssueHandler() {
	return http.get("http://localhost/api/issues/current", () =>
		Response.json({ status: "none", issue: null, stale: false }),
	);
}

export function workspaceSummariesResult(
	currentIssue: CurrentIssueContext = { status: "none", issue: null, stale: false },
): WorkspaceSummaries {
	return {
		current: {
			currentIssue,
			outgoingCommits: { observedAt: "2026-01-01T00:00:00Z", max: 0, repositories: [] },
		},
		servers: null,
	};
}

export function workspaceSummariesHandler(currentIssue?: CurrentIssueContext | (() => CurrentIssueContext)) {
	return http.get("http://localhost/api/workspaces/summaries", () =>
		Response.json(workspaceSummariesResult(typeof currentIssue === "function" ? currentIssue() : currentIssue)),
	);
}

export function emptyWorkspaceSummariesHandler() {
	return workspaceSummariesHandler();
}

export function workspaceAgentsResult(agents: readonly WorkspaceAgent[] = [], coreId = "local-core") {
	return { status: "available", observedAt: "2026-01-01T00:00:00Z", coreId, agents } as const;
}

export function crossWorkspaceAgentsResult(
	servers: CrossWorkspaceAgents["servers"] = null,
	current: CrossWorkspaceAgents["current"] = workspaceAgentsResult(),
): CrossWorkspaceAgents {
	return { current, servers };
}

export function emptyWorkspaceAgentsHandlers() {
	return [
		http.get("http://localhost/api/workspace/agents", () => Response.json(workspaceAgentsResult())),
		http.get("http://localhost/api/workspaces/agents", () => Response.json(crossWorkspaceAgentsResult())),
	];
}

export function reviewContextHandlers() {
	return [
		...emptyWorkspaceAgentsHandlers(),
		unconfiguredHubHandler(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		configurationReloadHandler(),
		noChunkPlansHandler(),
	];
}

export function configurationReloadResult(
	overrides: Partial<ConfigurationReload["concerns"]> = {},
): ConfigurationReload {
	const concerns: ConfigurationReload["concerns"] = {
		serverHubUrl: {
			status: "accepted",
			source: { scope: "user", path: "/fixture/config.yaml", provenance: "file" },
			retainedPriorValue: false,
		},
		servers: {
			status: "accepted",
			source: { scope: "user", path: "/fixture/server-hub.yaml", provenance: "file" },
			retainedPriorValue: false,
		},
		currentIssue: {
			status: "accepted",
			source: { scope: "workspace", path: "/fixture/state.json", provenance: "file" },
			retainedPriorValue: false,
		},
		...overrides,
	};
	return { ok: Object.values(concerns).every((concern) => concern.status === "accepted"), concerns };
}

export function configurationReloadHandler() {
	return http.post("http://localhost/api/configuration/reload", () => Response.json(configurationReloadResult()));
}

/** Unrelated review scenarios explicitly opt out of configured destinations. */
export function unconfiguredHubHandler() {
	return http.get("http://localhost/api/server-hub/selection", () => {
		const selection: ServerHubSelection = {
			source: { status: "unconfigured", url: null },
			servers: null,
			lastSuccessAt: null,
			error: null,
			stale: false,
		};
		return Response.json(selection);
	});
}
