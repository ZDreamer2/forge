import { lstat, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { type GitProcess, gitFailure, preflightRepository } from "../../../../../../lib/git/index.ts";
import type { RootedCodebase } from "../../../../../workspace-config/index.ts";
import {
	createScope,
	inside,
	type RepositoryResolution,
	repositoryExclusions,
} from "../../../../../workspace-repositories/index.ts";
import {
	createWorkspaceTree,
	type MarkdownBytes,
	type TreeEntry,
	type TreeNode,
	type WorkspaceTree,
} from "../../../../../workspace-tree/index.ts";
import type { ComparisonSource, DiscoveredComparison } from "../../../comparison-source.ts";
import { compare } from "./comparison.ts";
import { line } from "./comparison-records.ts";
import { createCurrentFileSize } from "./current-file-size.ts";
import { createFileContent } from "./file-content.ts";
import { createFileDiff } from "./file-diff.ts";
import { createFileObservations } from "./file-observations.ts";
import { createMarkdownBytes } from "./markdown-bytes.ts";
import { materializeChange } from "./pair-statistics.ts";
import type { Descriptor } from "./types.ts";

interface WorkingChangesDiscovery {
	readonly kind: "working-changes-discovery";
}

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly codebases: readonly RootedCodebase[];
	readonly git: GitProcess;
}

function side(mode: string): { kind: "file" | "symlink" | "directory" } | undefined {
	return mode === "000000"
		? undefined
		: { kind: mode === "120000" ? "symlink" : mode === "040000" ? "directory" : "file" };
}

export function createWorkingComparison(deps: Deps): ComparisonSource {
	const changes = createWorkingChanges(deps);
	return {
		async discover(signal) {
			const discovery = await changes.discover(signal);
			const materialize: DiscoveredComparison["materialize"] = async ({ signal, markdownBytes }) => {
				const tree = await changes.materialize(discovery, signal, { markdownBytes });
				return { tree, currentByteSize: (node, signal) => changes.currentByteSize(tree, node, signal) };
			};
			return {
				materialize,
				async withMaterialized(options, use) {
					return changes.withObservations(await materialize(options), options.signal, use);
				},
				fileDiff: ({ path, signal, context }) => changes.fileDiff(discovery, path, signal, context),
				fileContent: ({ path, signal }) => changes.fileContent(discovery, path, signal),
			};
		},
	};
}

export function createWorkingChanges(deps: Deps) {
	const repositories = deps.repositories.map((repository) => ({ ...repository }));
	const root = resolve(deps.root);
	const collectedTrees = new WeakMap<WorkspaceTree, ReadonlySet<TreeNode>>();
	const descriptors = new WeakMap<WorkspaceTree, ReadonlyMap<string, Descriptor>>();
	const discoveries = new WeakMap<WorkingChangesDiscovery, WorkspaceTree>();

	const fileDiff = createFileDiff({ ...deps, root, repositories, descriptors });
	const fileContent = createFileContent({ ...deps, root, repositories, descriptors });
	const markdownBytesFor = createMarkdownBytes({ ...deps, root, repositories });
	const currentByteSize = createCurrentFileSize({ ...deps, root, repositories, collectedTrees });
	async function discover(signal?: AbortSignal): Promise<WorkingChangesDiscovery> {
		if ((await realpath(root)) !== root) throw new Error("Workspace location changed");

		const pending = new Map<string, Descriptor>();
		const collected: TreeEntry[][] = new Array(repositories.length);
		const controller = new AbortController();
		signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
		let firstFailure: Error | undefined;
		let cursor = 0;

		async function lane() {
			while (cursor < repositories.length) {
				const number = cursor++;
				const repository = repositories[number];
				if (!repository) continue;
				signal?.throwIfAborted();
				if (repository.status === "missing") continue;
				try {
					const location = resolve(root, repository.path);
					const participantRoot = await realpath(location);
					if (!inside(root, participantRoot) || !(await lstat(participantRoot)).isDirectory()) {
						throw new Error("Participating repository location changed");
					}
					const probe = await deps.git(
						participantRoot,
						["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-path", "objects"],
						{ signal },
					);
					if (probe.code !== 0) throw gitFailure("rev-parse", probe);
					// Frame with the known root: splitting lines would corrupt newline-bearing roots.
					const prefix = Buffer.from(`${repository.gitRoot}\n`);
					if (!probe.stdout.subarray(0, prefix.length).equals(prefix))
						throw new Error("Participating repository Git root changed");
					const gitRoot = await realpath(repository.gitRoot);
					const objectPath = line(probe.stdout.subarray(prefix.length));
					if (
						gitRoot !== repository.gitRoot ||
						!inside(gitRoot, participantRoot) ||
						(repository.path !== "." && gitRoot !== participantRoot)
					) {
						throw new Error("Participating repository Git root changed");
					}
					await preflightRepository(deps.git, gitRoot, signal, objectPath);
					const exclusions = repositoryExclusions(root, repository.path, participantRoot, repositories);
					const pathspec = (path: string) => relative(gitRoot, path).split(sep).join("/");
					const scope = [
						"--",
						`:(top,literal)${pathspec(participantRoot)}`,
						...new Set(exclusions.map((path) => `:(top,exclude,literal)${pathspec(path)}`)),
					];
					const inScope = createScope(gitRoot, root, participantRoot, exclusions);
					const parsed = await compare(deps.git, gitRoot, scope, inScope, signal);
					const publishedPath = (path: string) =>
						repository.path === "."
							? relative(root, resolve(gitRoot, path)).split(sep).join("/")
							: `${repository.path}/${path}`;
					parsed.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
					const entries = parsed.map((item) => {
						pending.set(publishedPath(item.path), { repository, change: item });
						const change: TreeEntry = {
							repo: repository.path,
							path: publishedPath(item.path),
							kind: item.kind,
							...(side(item.oldMode) ? { base: side(item.oldMode) } : {}),
							...(side(item.newMode) ? { current: side(item.newMode) } : {}),
							...(item.from === undefined
								? {}
								: { from: publishedPath(item.from), renameContentChanged: item.renameContentChanged }),
						};
						return change;
					});
					entries.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
					collected[number] = entries;
				} catch (cause) {
					const error = new Error(`Change collection failed for repository ${repository.path}`, { cause });
					firstFailure ??= error;
					controller.abort(error);
					throw error;
				}
			}
		}
		// Join both lanes so failed collections cannot leave a peer's Git/filter work alive.
		const settled = await Promise.allSettled([lane(), lane()]);
		const failed = settled.find((result) => result.status === "rejected");
		if (failed?.status === "rejected") throw firstFailure ?? failed.reason;
		signal.throwIfAborted();

		// Keep canonical side ownership private until statistics materialization is complete.
		const tree = createWorkspaceTree({
			root,
			repositories: repositories.filter((item) => item.status === "available"),
			codebases: deps.codebases,
		});
		for (const batch of collected) for (const entry of batch ?? []) tree.insert(entry);
		descriptors.set(tree, pending);
		const discovery: WorkingChangesDiscovery = Object.freeze({ kind: "working-changes-discovery" });
		discoveries.set(discovery, tree);
		return discovery;
	}

	async function materialize(
		discovery: WorkingChangesDiscovery,
		signal?: AbortSignal,
		options?: { readonly markdownBytes?: boolean },
	): Promise<WorkspaceTree> {
		const authority = discoveries.get(discovery);
		if (!authority) throw new Error("Unknown source discovery");
		const pending = descriptors.get(authority);
		if (!pending) throw new Error("Unknown source discovery");
		const canonicalNodes = authority.nodes;
		const completed = new Map<string, Descriptor>();
		const markdownSizes = new Map<string, MarkdownBytes | null>();
		const batches = repositories.map((repository) =>
			[...pending].filter(([, item]) => item.repository.path === repository.path),
		);
		const controller = new AbortController();
		signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
		let firstFailure: Error | undefined;
		let cursor = 0;
		async function lane() {
			while (cursor < batches.length) {
				const batch = batches[cursor++];
				if (!batch) continue;
				for (const [path, descriptor] of batch) {
					try {
						const change = await materializeChange(deps.git, descriptor.repository.gitRoot, descriptor.change, signal);
						completed.set(path, { ...descriptor, change });
						const node = canonicalNodes.get(path);
						if (
							options?.markdownBytes &&
							node &&
							/\.md$/i.test(node.path) &&
							node.base?.kind !== "directory" &&
							node.current?.kind !== "directory"
						) {
							markdownSizes.set(path, await markdownBytesFor({ ...descriptor, change }, node, signal));
						}
					} catch (cause) {
						const error = new Error(`Change collection failed for repository ${descriptor.repository.path}`, { cause });
						firstFailure ??= error;
						controller.abort(error);
						throw error;
					}
				}
			}
		}
		const settled = await Promise.allSettled([lane(), lane()]);
		const failed = settled.find((result) => result.status === "rejected");
		if (failed?.status === "rejected") throw firstFailure ?? failed.reason;
		signal.throwIfAborted();
		const tree = createWorkspaceTree(authority.context);
		for (const entry of authority.entries) {
			const descriptor = completed.get(entry.path);
			if (!descriptor?.change.statistics) throw new Error("Missing collected statistics");
			tree.insert({
				repo: entry.repo,
				path: entry.path,
				kind: entry.kind,
				from: entry.from,
				renameContentChanged: entry.renameContentChanged,
				base: entry.base,
				current: entry.current,
				statistics: descriptor.change.statistics,
				...(markdownSizes.has(entry.path) ? { markdownBytes: markdownSizes.get(entry.path) } : {}),
			});
		}
		descriptors.set(tree, completed);
		collectedTrees.set(tree, new Set(tree.entries));
		return tree;
	}
	return {
		currentByteSize,
		withObservations: createFileObservations({ ...deps, root, repositories, descriptors }),
		discover,
		materialize,
		async collect(signal?: AbortSignal, options?: { readonly markdownBytes?: boolean }): Promise<WorkspaceTree> {
			return materialize(await discover(signal), signal, options);
		},
		async fileDiff(
			observation: WorkingChangesDiscovery | WorkspaceTree,
			path: string,
			signal?: AbortSignal,
			context: 3 | "all" = 3,
		) {
			const tree = "kind" in observation ? discoveries.get(observation) : observation;
			if (!tree) throw new Error("Unknown source discovery");
			return fileDiff(tree, path, signal, context);
		},
		async fileContent(observation: WorkingChangesDiscovery | WorkspaceTree, path: string, signal?: AbortSignal) {
			const tree = "kind" in observation ? discoveries.get(observation) : observation;
			if (!tree) throw new Error("Unknown source discovery");
			return fileContent(tree, path, signal);
		},
	};
}
