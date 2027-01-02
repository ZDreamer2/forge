import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	createHistoricalRead,
	type GitRun,
	gitOidPattern,
	type HistoricalRead,
	historicalConfig,
	withHistoricalScope,
} from "./historical-read.ts";
import { type GitProcess, preflightRepository } from "./process.ts";

const MiB = 1024 * 1024;
const unavailable = "The pinned Git revisions are unavailable";
const readFailure = "A required object in the pinned Git revisions is unavailable";
const fileLimit = 64 * MiB;
const scratchLimit = 96 * MiB;
const auxiliaryLimit = MiB;

export class RevisionStoreError extends Error {}

type RevisionSide = "base" | "head";

export interface RevisionScope extends HistoricalRead {
	readonly base: string;
	readonly head: string;
	readonly scratchBytes: number;
	readBlob(side: RevisionSide, path: string, maxStdoutBytes?: number): Promise<Buffer>;
	listTree(side: RevisionSide, maxStdoutBytes?: number): Promise<Buffer>;
}

export interface RevisionLease {
	readonly base: string;
	readonly head: string;
	readonly scratchBytes: number;
	readonly reusable: boolean;
	withScope<T>(signal: AbortSignal, use: (scope: RevisionScope) => Promise<T>): Promise<T>;
	retire(): Promise<void>;
}

interface RevisionInput {
	checkout?: string;
	remote: { url: string; protocol: "ssh" | "https" | "file" };
	base: string;
	head: string;
	signal?: AbortSignal;
}

interface Deps {
	git: GitProcess;
	scratchRoot?: string;
	maxFileBytes?: number;
	maxScratchBytes?: number;
	maxTotalScratchBytes?: number;
	capacity?: number;
	timeoutMs?: number;
	removeDirectory?: (path: string) => Promise<void>;
}

const fullOid = gitOidPattern("sha1");
const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

export function createRevisionStore({
	git,
	scratchRoot = tmpdir(),
	maxFileBytes = fileLimit,
	maxScratchBytes = scratchLimit,
	capacity = 2,
	timeoutMs = 25_000,
	removeDirectory = (path) => rm(path, { recursive: true, force: true }),
	maxTotalScratchBytes,
}: Deps) {
	if (
		!Number.isSafeInteger(capacity) ||
		capacity < 1 ||
		!Number.isSafeInteger(maxFileBytes) ||
		maxFileBytes < 512 ||
		maxFileBytes % 512 ||
		!Number.isSafeInteger(maxScratchBytes) ||
		maxScratchBytes < 1 ||
		!Number.isSafeInteger(timeoutMs) ||
		timeoutMs < 1 ||
		timeoutMs > 2_147_483_647
	) {
		throw new TypeError("Invalid revision store limits");
	}

	// Each acquisition can hold a guarded pack, its index, a shallow boundary file, and bare metadata.
	const peakBytes = 3 * maxFileBytes + auxiliaryLimit;
	const aggregateLimit = maxTotalScratchBytes ?? capacity * peakBytes + 4 * maxScratchBytes;
	if (!Number.isSafeInteger(peakBytes) || !Number.isSafeInteger(aggregateLimit) || aggregateLimit < 1) {
		throw new TypeError("Invalid revision store capacity");
	}
	let activeAcquisitions = 0;
	let chargedBytes = 0;

	async function openRevisions({
		checkout,
		base,
		head,
		remote,
		signal: callerSignal,
	}: RevisionInput): Promise<RevisionLease> {
		callerSignal?.throwIfAborted();
		if (!fullOid.test(base) || !fullOid.test(head)) throw new RevisionStoreError("Invalid pinned Git revisions");
		if (activeAcquisitions >= capacity) {
			throw new RevisionStoreError("Pinned Git acquisition capacity is exhausted");
		}
		if (chargedBytes > aggregateLimit - peakBytes) {
			throw new RevisionStoreError("Pinned Git storage capacity is exhausted");
		}
		activeAcquisitions += 1;
		let charge = peakBytes;
		chargedBytes += charge;
		let directory: string | undefined;
		const controller = new AbortController();
		const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
		const timer = setTimeout(
			() => controller.abort(new RevisionStoreError("Pinned Git acquisition timed out")),
			timeoutMs,
		);
		async function dispose() {
			try {
				if (directory) await removeDirectory(directory);
			} catch {
				throw new RevisionStoreError("Pinned Git scratch cleanup failed");
			}
			chargedBytes -= charge;
		}

		try {
			const scratch = await mkdtemp(join(scratchRoot, "forge-revisions-"));
			directory = scratch;
			const run = bindRun(git, scratch, signal);
			const initialized = await run(["init", "--bare", "--template=", "--object-format=sha1", "."]);
			if (initialized.code !== 0) throw new RevisionStoreError(unavailable);
			await preflightRepository((_, args, options) => run(args, options), scratch, signal, join(scratch, "objects"));
			// Git needs a real empty object to compare a clipped side using its blob diff engine.
			const empty = await run(["hash-object", "-w", "--stdin"], { input: Buffer.alloc(0), maxStdoutBytes: 64 });
			if (empty.code !== 0 || empty.stdout.toString("ascii") !== `${emptyBlob}\n`) {
				throw new RevisionStoreError(unavailable);
			}
			const alternate = checkout ? await reusableObjects(git, checkout, signal) : undefined;
			if (alternate) {
				const info = join(scratch, "objects", "info");
				await mkdir(info, { recursive: true });
				await writeFile(join(info, "alternates"), `${alternate.path}\n`, { flag: "wx" });
			}
			const revisions = [...new Set([base, head])];
			const candidates = alternate?.tip ? [...new Set([...revisions, alternate.tip])] : revisions;
			const absent = await missingRevisions(run, candidates);
			const missing = revisions.filter((oid) => absent.includes(oid));
			let scratchBytes = await storedBytes(scratch);
			if (scratchBytes > auxiliaryLimit || scratchBytes > maxScratchBytes) {
				throw new RevisionStoreError("Pinned Git acquisition exceeded its storage budget");
			}
			if (missing.length) {
				const tips = candidates.filter((oid) => !absent.includes(oid));
				await fetchRevisions(run, remote, missing, tips, maxFileBytes);
				if ((await missingRevisions(run, revisions)).length) throw new RevisionStoreError(unavailable);
				scratchBytes = await storedBytes(scratch);
			}
			if (scratchBytes > maxScratchBytes || scratchBytes > peakBytes) {
				throw new RevisionStoreError("Pinned Git acquisition exceeded its storage budget");
			}
			signal.throwIfAborted();
			chargedBytes -= charge - scratchBytes;
			charge = scratchBytes;
			return createLease(git, scratch, { base, head, scratchBytes }, dispose);
		} catch (error) {
			await dispose();
			signal.throwIfAborted();
			if (error instanceof RevisionStoreError) throw error;
			throw new RevisionStoreError(unavailable);
		} finally {
			clearTimeout(timer);
			activeAcquisitions -= 1;
		}
	}

	return { openRevisions };
}

type PinnedStorage = Pick<RevisionScope, "base" | "head" | "scratchBytes">;

function createLease(
	git: GitProcess,
	directory: string,
	pinned: PinnedStorage,
	dispose: () => Promise<void>,
): RevisionLease {
	const borrowers = new Set<Promise<unknown>>();
	let retirement: Promise<void> | undefined;
	let invalid = false;

	function borrow<T>(callerSignal: AbortSignal, use: (scope: RevisionScope) => Promise<T>): Promise<T> {
		function objectFailure() {
			invalid = true;
			return new RevisionStoreError(readFailure);
		}
		return withHistoricalScope(
			callerSignal,
			(signal) => bindRun(git, directory, signal),
			objectFailure,
			() => new RevisionStoreError("The pinned Git scope has closed"),
			(read, signal) =>
				use({
					...pinned,
					...createHistoricalRead({
						read,
						signal,
						pin: pinned,
						format: "sha1",
						objectFailure,
						storedEmptyBlob: emptyBlob,
						invalidBlobData: (message) => new RevisionStoreError(message),
					}),
					readBlob: (side, path, maxStdoutBytes) =>
						read(["cat-file", "blob", `${pinned[side]}:${path}`], { maxStdoutBytes }),
					listTree: (side, maxStdoutBytes) =>
						read(["ls-tree", "-r", "-z", "--full-tree", pinned[side]], { maxStdoutBytes }),
				}),
		);
	}

	return {
		...pinned,
		get reusable() {
			return !invalid && !retirement;
		},
		withScope(signal, use) {
			if (retirement) return Promise.reject(new RevisionStoreError("The pinned Git revisions have been retired"));
			const operation = borrow(signal, use);
			borrowers.add(operation);
			operation.then(
				() => borrowers.delete(operation),
				() => borrowers.delete(operation),
			);
			return operation;
		},
		retire() {
			retirement ??= Promise.allSettled([...borrowers]).then(dispose);
			return retirement;
		},
	};
}

function bindRun(git: GitProcess, directory: string, signal: AbortSignal): GitRun {
	return (args, options) =>
		git(directory, [...historicalConfig, ...args], {
			...options,
			signal: options?.signal ?? signal,
			revisionScope: true,
		});
}

async function reusableObjects(git: GitProcess, checkout: string, signal: AbortSignal) {
	const options = { signal, revisionScope: true };
	try {
		const location = await git(
			checkout,
			["rev-parse", "--path-format=absolute", "--git-path", "objects", "--show-object-format"],
			options,
		);
		const output = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(location.stdout);
		if (!output.endsWith("\nsha1\n")) return;
		const path = output.slice(0, -"\nsha1\n".length);
		if (location.code !== 0 || !isAbsolute(path) || /[\r\n]/.test(path) || (await realpath(path)) !== path) return;
		if (!(await lstat(path)).isDirectory()) return;
		for (const child of ["info", "pack", "info/alternates", "info/http-alternates"]) {
			const marker = await optionalStat(join(path, child));
			if (marker && (child.includes("/") || !marker.isDirectory())) return;
		}
		await preflightRepository(
			(cwd, args, overrides) => git(cwd, args, { ...overrides, revisionScope: true }),
			checkout,
			signal,
			path,
		);
		const tip = await git(checkout, ["rev-parse", "--verify", "HEAD"], options);
		const oid = tip.stdout.toString("ascii").trim();
		return { path, tip: tip.code === 0 && fullOid.test(oid) ? oid : undefined };
	} catch {
		signal.throwIfAborted();
		return undefined;
	}
}

async function optionalStat(path: string) {
	try {
		return await lstat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}

async function missingRevisions(run: GitRun, revisions: readonly string[]) {
	const result = await run(["cat-file", "--batch-check=%(objecttype)"], {
		input: Buffer.from(revisions.map((oid) => `${oid}\n${oid}^{tree}\n`).join("")),
		maxStdoutBytes: 1024,
	});
	if (result.code !== 0) throw new RevisionStoreError(unavailable);
	const types = result.stdout.toString("utf8").split("\n");
	return revisions.filter((_, index) => types[2 * index] !== "commit" || types[2 * index + 1] !== "tree");
}

async function fetchRevisions(
	run: GitRun,
	{ url, protocol }: RevisionInput["remote"],
	missing: readonly string[],
	tips: readonly string[],
	maxFileBytes: number,
) {
	// Protocol v1 carries one pack inline. V2 can accept additional packfile URIs.
	const transport = [
		"-c",
		"protocol.allow=never",
		"-c",
		`protocol.${protocol}.allow=always`,
		"-c",
		"protocol.version=1",
		"-c",
		"fetch.bundleURI=",
	];
	if (protocol === "https") {
		transport.push("-c", "http.followRedirects=false", "-c", `http.${url}.followRedirects=false`);
	}
	const effective = await run([...transport, "ls-remote", "--get-url", "--", url], { maxStdoutBytes: 4096 });
	if (effective.code !== 0 || effective.stdout.toString("utf8") !== `${url}\n`) {
		throw new RevisionStoreError("Private Git transport does not match the approved origin");
	}
	const fetched = await run(
		[
			...transport,
			"-c",
			"fetch.unpackLimit=1",
			"-c",
			"transfer.unpackLimit=1",
			"-c",
			"fetch.writeCommitGraph=false",
			"-c",
			"fetch.parallel=1",
			"-c",
			"pack.writeReverseIndex=false",
			"fetch",
			"--no-tags",
			"--no-recurse-submodules",
			"--no-auto-gc",
			"--no-write-fetch-head",
			"--refmap=",
			...(tips.length ? tips.map((oid) => `--negotiation-tip=${oid}`) : ["--depth=1"]),
			// Git's infinite-depth marker preserves negotiation and requires smart HTTP.
			// Dumb HTTP can write loose objects and follow repository-provided alternates.
			...(protocol === "https" && tips.length ? ["--depth=2147483647"] : []),
			"--",
			url,
			...missing,
		],
		{ maxFileBytes, maxOutputBytes: MiB },
	);
	if (fetched.code !== 0) throw new RevisionStoreError(unavailable);
}

async function storedBytes(directory: string): Promise<number> {
	let total = 0;
	for (const name of await readdir(directory)) {
		const path = join(directory, name);
		const stat = await lstat(path);
		if (stat.isDirectory()) total += await storedBytes(path);
		else if (stat.isFile()) total += stat.size;
		else throw new RevisionStoreError("Invalid pinned Git scratch storage");
	}
	return total;
}
