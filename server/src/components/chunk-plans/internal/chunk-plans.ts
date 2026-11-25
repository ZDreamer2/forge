import { lstat, opendir, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
	OutsideLiveRepositoryScope,
	type RepositoryResolution,
	requireLiveRepositoryScope,
} from "../../workspace-repositories/index.ts";

export type ChunkPlanEntry = { planPath: string; chunkNumber: string; name: string };
export type ChunkPlanIssueContext =
	| { status: "selected"; issue: { id: string | null; forgeDirectory: string }; stale: boolean }
	| { status: "none" | "unavailable"; issue: null; stale: boolean };
export type ChunkPlanCatalog = {
	status: "available" | "none" | "unavailable" | "unlistable";
	issue: { id: string | null; forgeDirectory: string } | null;
	stale: boolean;
	entries: ChunkPlanEntry[];
	defaultPlanPath: string | null;
};
type Deps = {
	root: string;
	repositories: readonly RepositoryResolution[];
	entryLimit?: number;
};
class Unlistable extends Error {}
function recognized(error: unknown): boolean {
	return (
		error instanceof Unlistable ||
		(error instanceof Error &&
			"code" in error &&
			["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ESTALE", "ENAMETOOLONG"].includes(String(error.code)))
	);
}
// Catalog paths must remain usable by the exact-path comparison query grammar.
function supportedPath(path: string) {
	return (
		!path.includes("\\") &&
		!path.includes("\0") &&
		!/^[a-z]:/i.test(path) &&
		path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}
function numeric(value: string) {
	return value.replace(/^0+/u, "") || "0";
}
function exact(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Listing observes metadata only; exact plan acquisition belongs to comparison. */
export function createChunkPlans({ root, repositories, entryLimit = 4096 }: Deps) {
	async function ordinary(target: string, directory: boolean, signal: AbortSignal) {
		try {
			await requireLiveRepositoryScope(root, repositories, target, signal, { allowParticipantRoot: true });
		} catch (error) {
			if (error instanceof OutsideLiveRepositoryScope) throw new Unlistable();
			throw error;
		}
		let ancestor = root;
		for (const part of relative(root, target).split(sep).filter(Boolean)) {
			ancestor = resolve(ancestor, part);
			const stat = await lstat(ancestor);
			signal.throwIfAborted();
			if (
				stat.isSymbolicLink() ||
				(await realpath(ancestor)) !== ancestor ||
				(ancestor !== target && !stat.isDirectory())
			)
				throw new Unlistable();
		}
		const stat = await lstat(target);
		if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) throw new Unlistable();
		signal.throwIfAborted();
	}
	return {
		async list(context: ChunkPlanIssueContext, signal: AbortSignal): Promise<ChunkPlanCatalog> {
			signal.throwIfAborted();
			const empty = { issue: context.issue, stale: context.stale, entries: [], defaultPlanPath: null };
			if (context.status !== "selected") return { ...empty, status: context.status };
			const issue = resolve(root, context.issue.forgeDirectory);
			const entries: ChunkPlanEntry[] = [];
			try {
				const issuePath = relative(root, issue).split(sep).join("/");
				if (issuePath !== "" && !supportedPath(issuePath)) throw new Unlistable();
				await ordinary(issue, true, signal);
				const directory = await opendir(issue);
				{
					let count = 0;
					for await (const entry of directory) {
						signal.throwIfAborted();
						if (++count > entryLimit) throw new Unlistable("ChunkPlan catalog exceeds entry bound");
						const match = /^(\d{2,})-(.+)$/u.exec(entry.name);
						if (!match?.[1] || !match[2]) continue;
						const chunk = resolve(issue, entry.name);
						const plan = resolve(chunk, "ChunkPlan.md");
						const planPath = relative(root, plan).split(sep).join("/");
						if (!supportedPath(planPath)) continue;
						try {
							await ordinary(chunk, true, signal);
							await ordinary(plan, false, signal);
							entries.push({
								planPath,
								chunkNumber: match[1],
								name: match[2],
							});
						} catch (error) {
							signal.throwIfAborted();
							if (!recognized(error)) throw error;
						}
					}
				}
				await ordinary(issue, true, signal);
			} catch (error) {
				signal.throwIfAborted();
				if (!recognized(error)) throw error;
				return { ...empty, status: "unlistable" };
			}
			entries.sort((a, b) => {
				const x = numeric(a.chunkNumber),
					y = numeric(b.chunkNumber);
				return y.length - x.length || exact(y, x) || exact(a.planPath, b.planPath);
			});
			return { ...empty, status: "available", entries, defaultPlanPath: entries[0]?.planPath ?? null };
		},
	};
}
