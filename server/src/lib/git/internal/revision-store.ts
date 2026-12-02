import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { GitOutputLimitError, type GitProcess, preflightRepository } from "./process.ts";

const MiB = 1024 * 1024;
const unavailable = "The pinned Git revisions are unavailable";
const readFailure = "A required object in the pinned Git revisions is unavailable";
const fileLimit = 64 * MiB;
const scratchLimit = 96 * MiB;
const auxiliaryLimit = MiB;

export class RevisionStoreError extends Error {}

type RevisionSide = "base" | "head";

export interface RevisionScope {
	readonly base: string;
	readonly head: string;
	readonly scratchBytes: number;
	readBlob(side: RevisionSide, path: string, maxStdoutBytes?: number): Promise<Buffer>;
	listTree(side: RevisionSide, maxStdoutBytes?: number): Promise<Buffer>;
	blobSizes(oids: readonly string[]): Promise<readonly number[]>;
	diff(options: {
		format: "patch" | "numstat" | "raw";
		paths?: readonly string[];
		context?: number;
		maxStdoutBytes?: number;
	}): Promise<Buffer>;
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
	capacity?: number;
	timeoutMs?: number;
}

const fullOid = /^[0-9a-f]{40}$/;
const privateConfig = [
	"-c",
	"core.attributesFile=/dev/null",
	"-c",
	"core.commitGraph=false",
	"-c",
	"core.multiPackIndex=false",
];

export function createRevisionStore({
	git,
	scratchRoot = tmpdir(),
	maxFileBytes = fileLimit,
	maxScratchBytes = scratchLimit,
	capacity = 2,
	timeoutMs = 25_000,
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

	// Each slot can hold a guarded pack, its index, a shallow boundary file, and bare repository metadata.
	const peakBytes = 3 * maxFileBytes + auxiliaryLimit;
	if (!Number.isSafeInteger(capacity * peakBytes)) throw new TypeError("Invalid revision store capacity");
	let activeScopes = 0;

	return {
		async withRevisions<T>(input: RevisionInput, use: (scope: RevisionScope) => Promise<T>): Promise<T> {
			const { checkout, base, head, remote } = input;
			const callerSignal = input.signal;
			callerSignal?.throwIfAborted();
			if (!fullOid.test(base) || !fullOid.test(head)) throw new RevisionStoreError("Invalid pinned Git revisions");
			if (activeScopes >= capacity) {
				throw new RevisionStoreError("Pinned Git acquisition capacity is exhausted");
			}
			activeScopes += 1;

			const controller = new AbortController();
			const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
			const timer = setTimeout(
				() => controller.abort(new RevisionStoreError("Pinned Git acquisition timed out")),
				timeoutMs,
			);
			let directory: string | undefined;
			const pending = new Set<Promise<Buffer>>();
			try {
				let scope: RevisionScope;
				try {
					const scratch = await mkdtemp(join(scratchRoot, "forge-revisions-"));
					directory = scratch;
					const run = (args: readonly string[], options?: Parameters<GitProcess>[2]) =>
						git(scratch, [...privateConfig, ...args], { ...options, signal, revisionScope: true });
					const initialized = await run(["init", "--bare", "--template=", "--object-format=sha1", "."]);
					if (initialized.code !== 0) throw new RevisionStoreError(unavailable);
					await preflightRepository(
						(_, args, options) => run(args, options),
						scratch,
						signal,
						join(scratch, "objects"),
					);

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
					scope = revisionScope(run, signal, pending, base, head, scratchBytes);
				} catch (error) {
					signal.throwIfAborted();
					if (error instanceof RevisionStoreError) throw error;
					throw new RevisionStoreError(unavailable);
				}
				return await runCallback(scope, use, signal);
			} finally {
				clearTimeout(timer);
				controller.abort(new RevisionStoreError("The pinned Git scope has closed"));
				await Promise.allSettled([...pending]);
				// Keep the slot occupied if the owned storage could not be released.
				if (directory) await removeScratch(directory);
				activeScopes -= 1;
			}
		},
	};
}

async function runCallback<T>(scope: RevisionScope, use: (scope: RevisionScope) => Promise<T>, signal: AbortSignal) {
	signal.throwIfAborted();
	let abort = () => {};
	const cancelled = new Promise<never>((_, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
	});
	try {
		// Observe late callback failure even if cancellation closes the scope first.
		const result = await Promise.race([
			Promise.resolve().then(() => {
				signal.throwIfAborted();
				return use(scope);
			}),
			cancelled,
		]);
		signal.throwIfAborted();
		return result;
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

function revisionScope(
	run: Run,
	signal: AbortSignal,
	pending: Set<Promise<Buffer>>,
	base: string,
	head: string,
	scratchBytes: number,
): RevisionScope {
	const revisions = { base, head };
	function read(args: readonly string[], options?: Parameters<Run>[1]) {
		const operation = (async () => {
			signal.throwIfAborted();
			try {
				const result = await run(args, options);
				signal.throwIfAborted();
				if (result.code === 0) return result.stdout;
			} catch (error) {
				signal.throwIfAborted();
				if (error instanceof GitOutputLimitError) throw error;
			}
			throw new RevisionStoreError(readFailure);
		})();
		pending.add(operation);
		operation.then(
			() => pending.delete(operation),
			() => pending.delete(operation),
		);
		return operation;
	}

	return {
		base,
		head,
		scratchBytes,
		readBlob: (side, path, maxStdoutBytes) =>
			read(["cat-file", "blob", `${revisions[side]}:${path}`], { maxStdoutBytes }),
		listTree: (side, maxStdoutBytes) =>
			read(["ls-tree", "-r", "-z", "--full-tree", revisions[side]], { maxStdoutBytes }),
		async blobSizes(oids) {
			signal.throwIfAborted();
			if (!oids.length) return [];
			if (!oids.every((oid) => fullOid.test(oid))) throw new RevisionStoreError("Invalid pinned Git blob IDs");
			const result = await read(["cat-file", "--batch-check=%(objecttype) %(objectsize)"], {
				input: Buffer.from(`${oids.join("\n")}\n`),
			});
			const lines = result.toString("utf8").split("\n");
			if (lines.pop() !== "" || lines.length !== oids.length) throw new RevisionStoreError(readFailure);
			return lines.map((line) => {
				const match = /^blob ([0-9]+)$/.exec(line);
				const size = Number(match?.[1]);
				if (!Number.isSafeInteger(size)) throw new RevisionStoreError(readFailure);
				return size;
			});
		},
		diff({ format, paths = [], context, maxStdoutBytes }) {
			const flags = format === "patch" ? ["--patch"] : [`--${format}`, "-z"];
			return read(
				[
					"--literal-pathspecs",
					"diff",
					"--no-ext-diff",
					"--no-textconv",
					...flags,
					...(context === undefined ? [] : [`--unified=${context}`]),
					base,
					head,
					"--",
					...paths,
				],
				{ maxStdoutBytes },
			);
		},
	};
}

async function removeScratch(directory: string): Promise<void> {
	try {
		await rm(directory, { recursive: true, force: true });
	} catch {
		throw new RevisionStoreError("Pinned Git scratch cleanup failed");
	}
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

type Run = (args: readonly string[], options?: Parameters<GitProcess>[2]) => ReturnType<GitProcess>;

async function missingRevisions(run: Run, revisions: readonly string[]) {
	const result = await run(["cat-file", "--batch-check=%(objecttype)"], {
		input: Buffer.from(revisions.map((oid) => `${oid}\n${oid}^{tree}\n`).join("")),
		maxStdoutBytes: 1024,
	});
	if (result.code !== 0) throw new RevisionStoreError(unavailable);
	const types = result.stdout.toString("utf8").split("\n");
	return revisions.filter((_, index) => types[2 * index] !== "commit" || types[2 * index + 1] !== "tree");
}

async function fetchRevisions(
	run: Run,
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
