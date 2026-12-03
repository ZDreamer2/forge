import { posix, relative, resolve, sep } from "node:path";
import type { RevisionScope } from "../../../../../../lib/git/index.ts";
import {
	createScope,
	type RepositoryResolution,
	repositoryExclusions,
} from "../../../../../workspace-repositories/index.ts";
import type { LineStatistics } from "../../../../../workspace-tree/index.ts";
import { readGitRecords } from "../../../git-records.ts";
import { GitLabMrError } from "../../../source-errors.ts";

type Side = {
	readonly gitPath: string;
	readonly oid: string;
	readonly mode: string;
};
type FileSide = Side & {
	readonly path: string;
	readonly kind: "file" | "symlink";
};
export type HistoricalChange = {
	readonly path: string;
	readonly gitPath: string;
	readonly kind: "added" | "deleted" | "modified" | "renamed";
	readonly base?: FileSide;
	readonly head?: FileSide;
	readonly baseDirectory: boolean;
	readonly headDirectory: boolean;
	readonly blobDiff: boolean;
};

const inventoryLimit = 8 * 1024 * 1024;
const statLimit = 128 * 1024;
const invalidInventory = "The pinned Git revision change records are unavailable";
const noChanges: LineStatistics = Object.freeze({ added: 0, removed: 0, binary: false });

function records(bytes: Buffer): string[] {
	try {
		return readGitRecords(bytes);
	} catch (error) {
		throw new GitLabMrError(
			error instanceof TypeError ? "The pinned Git revisions contain unsupported path encoding" : invalidInventory,
		);
	}
}

function gitPath(path: string | undefined): string {
	if (!path || path.split("/").some((part) => !part || part === "." || part === "..")) {
		throw new GitLabMrError(invalidInventory);
	}
	return path;
}

function readRaw(bytes: Buffer) {
	const fields = records(bytes);
	const pairs: { base: Side; head: Side }[] = [];
	for (let index = 0; index < fields.length; ) {
		const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([AMDT]|R[0-9]{1,3})$/.exec(
			fields[index++] ?? "",
		);
		if (!match) throw new GitLabMrError(invalidInventory);
		const path = gitPath(fields[index++]);
		const destination = match[5]?.startsWith("R") ? gitPath(fields[index++]) : path;
		pairs.push({
			base: { gitPath: path, mode: match[1] as string, oid: match[3] as string },
			head: { gitPath: destination, mode: match[2] as string, oid: match[4] as string },
		});
	}
	return pairs;
}

function addAncestors(path: string, paths: Set<string>) {
	for (let parent = posix.dirname(path); parent !== "." && !paths.has(parent); parent = posix.dirname(parent)) {
		paths.add(parent);
	}
}

export async function discoverChanges(
	scope: RevisionScope,
	root: string,
	repositories: readonly RepositoryResolution[],
	repository: Extract<RepositoryResolution, { status: "available" }>,
	signal: AbortSignal,
): Promise<ReadonlyMap<string, HistoricalChange>> {
	const participant = resolve(root, repository.path);
	const gitRoot = repository.gitRoot;
	const exclusions = repositoryExclusions(root, repository.path, participant, repositories);
	const inScope = createScope(gitRoot, root, participant, exclusions);
	const raw = readRaw(await scope.diff({ format: "raw", maxStdoutBytes: inventoryLimit }));
	const gitDirectories = new Set<string>();
	for (const { base, head } of raw) {
		addAncestors(base.gitPath, gitDirectories);
		addAncestors(head.gitPath, gitDirectories);
	}
	async function scoped(side: Side): Promise<FileSide | undefined> {
		signal.throwIfAborted();
		if (side.mode === "000000" || side.mode === "160000") return;
		const absolute = resolve(gitRoot, side.gitPath);
		if (absolute === participant || !(await inScope(side.gitPath))) return;
		if (side.mode !== "100644" && side.mode !== "100755" && side.mode !== "120000") {
			throw new GitLabMrError(invalidInventory);
		}
		return {
			...side,
			path: relative(root, absolute).split(sep).join("/"),
			kind: side.mode === "120000" ? "symlink" : "file",
		};
	}
	const baseDirectories = new Set<string>();
	const headDirectories = new Set<string>();
	const changes = new Map<string, Omit<HistoricalChange, "baseDirectory" | "headDirectory">>();
	for (const pair of raw) {
		const base = await scoped(pair.base);
		const head = await scoped(pair.head);
		const selected = head ?? base;
		if (!selected) continue;
		const { path, gitPath } = selected;
		if (base) addAncestors(base.path, baseDirectories);
		if (head) addAncestors(head.path, headDirectories);
		if (changes.has(path)) throw new GitLabMrError(invalidInventory);
		const kind = !base ? "added" : !head ? "deleted" : base.path === head.path ? "modified" : "renamed";
		// Literal path filtering still recurses into directories and can change Git's
		// rename matching. Compare the selected blobs when a path filter could alter the pair.
		const blobDiff =
			pair.base.gitPath !== pair.head.gitPath ||
			gitDirectories.has(gitPath) ||
			(base && head && base.kind !== head.kind) ||
			(!base && pair.base.mode !== "000000") ||
			(!head && pair.head.mode !== "000000");
		changes.set(path, { path, gitPath, kind, base, head, blobDiff: Boolean(blobDiff) });
	}
	const ordered = [...changes].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
	return new Map(
		ordered.map(([path, change]) => [
			path,
			{
				...change,
				baseDirectory: !change.base && baseDirectories.has(path),
				headDirectory: !change.head && headDirectories.has(path),
			},
		]),
	);
}

function parseStatistics(record: string) {
	const match = /^([0-9]+|-)\t([0-9]+|-)\t([\s\S]*)$/.exec(record);
	if (!match || (match[1] === "-") !== (match[2] === "-")) {
		throw new GitLabMrError(invalidInventory);
	}
	const binary = match[1] === "-";
	const added = binary ? 0 : Number(match[1]);
	const removed = binary ? 0 : Number(match[2]);
	if (!Number.isSafeInteger(added) || !Number.isSafeInteger(removed)) {
		throw new GitLabMrError(invalidInventory);
	}
	return { path: match[3], counts: { added, removed, binary } };
}

async function ordinaryStatistics(scope: RevisionScope, paths: readonly string[]) {
	const expected = new Set(paths);
	const counts = new Map<string, LineStatistics>();
	const bytes = await scope.diff({ format: "numstat", paths, renames: false, maxStdoutBytes: statLimit });
	for (const record of records(bytes)) {
		const parsed = parseStatistics(record);
		const path = gitPath(parsed.path);
		if (!expected.delete(path)) throw new GitLabMrError(invalidInventory);
		counts.set(path, parsed.counts);
	}
	return counts;
}

async function blobStatistics(scope: RevisionScope, change: HistoricalChange): Promise<LineStatistics> {
	const bytes = await scope.diffBlobs({
		base: change.base?.oid,
		head: change.head?.oid,
		format: "numstat",
		maxStdoutBytes: statLimit,
	});
	const [record, ...objects] = records(bytes);
	if (record === undefined) return noChanges;
	const { path, counts } = parseStatistics(record);
	// Git frames a blob pair as an empty pathname followed by its two object IDs.
	if (path !== "" || objects.length !== 2 || !objects.every((oid) => /^[0-9a-f]{40}$/.test(oid))) {
		throw new GitLabMrError(invalidInventory);
	}
	return counts;
}

export async function changeStatistics(scope: RevisionScope, change: HistoricalChange): Promise<LineStatistics> {
	if (change.blobDiff) return blobStatistics(scope, change);
	const path = change.gitPath;
	return (await ordinaryStatistics(scope, [path])).get(path) ?? noChanges;
}

export async function inventoryStatistics(
	scope: RevisionScope,
	changes: Iterable<HistoricalChange>,
	signal: AbortSignal,
): Promise<ReadonlyMap<string, LineStatistics>> {
	const statistics = new Map<string, LineStatistics>();
	let batch: HistoricalChange[] = [];
	let batchBytes = 0;
	async function flush() {
		if (!batch.length) return;
		const counts = await ordinaryStatistics(
			scope,
			batch.map(({ gitPath }) => gitPath),
		);
		for (const change of batch) {
			statistics.set(change.path, counts.get(change.gitPath) ?? noChanges);
		}
		batch = [];
		batchBytes = 0;
	}
	for (const change of changes) {
		signal.throwIfAborted();
		if (change.blobDiff) {
			statistics.set(change.path, await blobStatistics(scope, change));
		} else {
			const bytes = Buffer.byteLength(change.gitPath) + 1;
			if (batchBytes + bytes > 32 * 1024) await flush();
			batchBytes += bytes;
			batch.push(change);
		}
	}
	await flush();
	return statistics;
}
