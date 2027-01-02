import { resolve } from "node:path";
import { FILE_CONTENT_LIMIT } from "../../../../../../lib/git/index.ts";
import type { RootedCodebase } from "../../../../../workspace-config/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import { createWorkspaceTree, type TreeNode } from "../../../../../workspace-tree/index.ts";
import type { ComparisonSource, DiscoveredComparison } from "../../../comparison-source.ts";
import type {
	ChunkPlanIdentity,
	ComparisonDiagnostic,
	FileContentMetadata,
	FileContentResult,
	FileDiffMetadata,
	FileDiffResult,
	FilePatchContext,
} from "../../../file-diff-result.ts";
import { withFileObservations } from "../../../file-observation.ts";
import { isChunkPlanPath } from "../../../selection.ts";
import { InvalidComparisonSelectionError } from "../../../source-errors.ts";
import { createLocalText, recognizedRefusal } from "./local-text.ts";
import { type PlanEntry, parsePlan } from "./parse-plan.ts";
import { syntheticPair } from "./synthetic-patch.ts";

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly codebases: readonly RootedCodebase[];
	readonly planPath: string;
}

export function createChunkPlanComparison(deps: Deps): ComparisonSource {
	const root = resolve(deps.root);
	const repositories = deps.repositories.map((repository) => ({ ...repository }));
	const local = createLocalText({ root, repositories });
	const comparison: ChunkPlanIdentity = Object.freeze({ kind: "chunk-plan", planPath: deps.planPath, synthetic: true });
	const baseline = { kind: "synthetic" as const, planPath: deps.planPath };
	const treeContext = {
		root,
		repositories: repositories.filter((repository) => repository.status === "available"),
		codebases: deps.codebases,
	};
	async function acquire(entry: PlanEntry, context: FilePatchContext, signal: AbortSignal) {
		signal.throwIfAborted();
		const content =
			entry.action === "CREATE"
				? await local.absence(entry.path, signal)
				: await local.read(entry.path, 8 * 1024 * 1024, signal);
		const baselineText = "text" in content && typeof content.text === "string" ? content.text : "";
		const pair = syntheticPair(entry, baselineText, context);
		signal.throwIfAborted();
		return { ...pair, baselineText, repo: content.repo };
	}
	function diagnostic(
		entry: PlanEntry,
		error: unknown,
		signal: AbortSignal,
	): Extract<ComparisonDiagnostic, { path: string }> {
		const refusal = recognizedRefusal(error, signal);
		if (!refusal) throw error;
		return { path: entry.path, action: entry.action, code: refusal.code, message: refusal.message };
	}
	return {
		async discover(signal) {
			if (!isChunkPlanPath(deps.planPath)) throw new InvalidComparisonSelectionError("Invalid ChunkPlan path");
			const document = await local.read(deps.planPath, 1024 * 1024, signal);
			const entries = parsePlan(document.text, deps.planPath);
			signal.throwIfAborted();
			const discovery: DiscoveredComparison = {
				withMaterialized(options, use) {
					return withFileObservations(options.signal, async (scope) =>
						use(scope(await discovery.materialize(options))),
					);
				},
				async materialize({ signal, markdownBytes }) {
					const tree = createWorkspaceTree(treeContext);
					const sizes = new Map<TreeNode, number>();
					const diagnostics: ComparisonDiagnostic[] = [];
					// Keep only numeric observations between entries, never the acquired local text.
					for (const entry of entries) {
						signal.throwIfAborted();
						if (!("path" in entry)) {
							diagnostics.push({
								...entry,
								code: "forbidden",
								message: "Destination is outside ordinary workspace paths",
							});
							continue;
						}
						try {
							const pair = await acquire(entry, 3, signal);
							const node = tree.insert({
								repo: pair.repo,
								path: entry.path,
								kind: entry.action === "CREATE" ? "added" : entry.action === "DELETE" ? "deleted" : "modified",
								...(entry.action === "CREATE" ? {} : { base: { kind: "file" as const } }),
								...(entry.action === "DELETE" ? {} : { current: { kind: "file" as const } }),
								statistics: pair.statistics,
								...(markdownBytes && /\.md$/i.test(entry.path) ? { markdownBytes: pair.markdownBytes } : {}),
							});
							if (node.current?.kind === "file") sizes.set(node, pair.currentBytes);
						} catch (error) {
							diagnostics.push(diagnostic(entry, error, signal));
						}
					}
					signal.throwIfAborted();
					return {
						tree,
						comparison,
						...(diagnostics.length ? { diagnostics } : {}),
						async currentByteSize(node, signal) {
							signal.throwIfAborted();
							const size = sizes.get(node);
							if (tree.nodes.get(node.path) !== node || size === undefined || node.current?.kind !== "file")
								throw new Error("Node is not a current file in this materialized comparison");
							return size;
						},
					};
				},
				async fileDiff({ path, context, signal }): Promise<FileDiffResult> {
					signal.throwIfAborted();
					const entry = entries.find((entry): entry is PlanEntry => "path" in entry && entry.path === path);
					if (!entry) return { kind: "not_changed" };
					let pair: Awaited<ReturnType<typeof acquire>>;
					try {
						pair = await acquire(entry, context, signal);
					} catch (error) {
						return { kind: "unavailable", path, baseline, diagnostic: diagnostic(entry, error, signal) };
					}
					const ownership = createWorkspaceTree(treeContext).insert({
						repo: pair.repo,
						path,
						base: entry.action === "CREATE" ? undefined : { kind: "file" },
						current: entry.action === "DELETE" ? undefined : { kind: "file" },
					});
					const metadata: FileDiffMetadata = {
						path,
						repo: pair.repo,
						baseline,
						context,
						changeKind: entry.action === "CREATE" ? "added" : entry.action === "DELETE" ? "deleted" : "modified",
						base: {
							path,
							kind: "file",
							present: entry.action !== "CREATE",
							...(ownership.base?.codebase ? { codebase: ownership.base.codebase } : {}),
						},
						current: {
							path,
							kind: "file",
							present: entry.action !== "DELETE",
							...(ownership.current?.codebase ? { codebase: ownership.current.codebase } : {}),
						},
						statistics: pair.statistics,
					};
					return pair.statistics.added || pair.statistics.removed
						? { ...metadata, kind: "text", patch: pair.patch }
						: { ...metadata, kind: "metadata_only" };
				},
				async fileContent({ path, signal }): Promise<FileContentResult> {
					signal.throwIfAborted();
					const entry = entries.find((entry): entry is PlanEntry => "path" in entry && entry.path === path);
					if (!entry) return { kind: "not_changed" };
					let pair: Awaited<ReturnType<typeof acquire>>;
					try {
						pair = await acquire(entry, 3, signal);
					} catch (error) {
						return { kind: "unavailable", path, baseline, diagnostic: diagnostic(entry, error, signal) };
					}
					const ownership = createWorkspaceTree(treeContext).insert({
						repo: pair.repo,
						path,
						base: entry.action === "CREATE" ? undefined : { kind: "file" },
						current: entry.action === "DELETE" ? undefined : { kind: "file" },
					});
					const metadata: FileContentMetadata = {
						path,
						repo: pair.repo,
						baseline,
						changeKind: entry.action === "CREATE" ? "added" : entry.action === "DELETE" ? "deleted" : "modified",
						base: {
							path,
							kind: "file",
							present: entry.action !== "CREATE",
							...(ownership.base?.codebase ? { codebase: ownership.base.codebase } : {}),
						},
						current: {
							path,
							kind: "file",
							present: entry.action !== "DELETE",
							...(ownership.current?.codebase ? { codebase: ownership.current.codebase } : {}),
						},
						statistics: pair.statistics,
					};
					const side: "base" | "current" = entry.action === "DELETE" ? "base" : "current";
					const content =
						entry.action === "CREATE"
							? entry.notes
							: entry.action === "DELETE"
								? pair.baselineText
								: entry.notes + pair.baselineText;
					if (Buffer.byteLength(content) > FILE_CONTENT_LIMIT) {
						return { ...metadata, kind: "unsupported", reason: "too_large", limitBytes: FILE_CONTENT_LIMIT };
					}
					return { ...metadata, kind: "text", side, content };
				},
			};
			return discovery;
		},
	};
}
