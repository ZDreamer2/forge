import { GitOutputLimitError, type GitProcess, gitInputLimit } from "./process.ts";

type DiffOutput = {
	format: "patch" | "numstat";
	context?: number;
	maxStdoutBytes?: number;
	text?: boolean;
};

type BlobPair = { base?: string; head?: string };
type BlobStatistics = { added: number; removed: number; binary: boolean };

export interface HistoricalRead {
	blobSizes(oids: readonly string[]): Promise<readonly number[]>;
	blobContent(oid: string, maxStdoutBytes?: number, signal?: AbortSignal): Promise<Buffer>;
	diff(
		options: Omit<DiffOutput, "format"> & {
			format: DiffOutput["format"] | "raw";
			paths?: readonly string[];
			renames?: boolean;
		},
	): Promise<Buffer>;
	blobStatistics(options: BlobPair & { maxStdoutBytes?: number }): Promise<BlobStatistics>;
	diffBlobs(options: BlobPair & Omit<DiffOutput, "format">): Promise<Buffer>;
}

export type RevisionPair = { readonly base: string | null; readonly head: string };
export type GitObjectFormat = "sha1" | "sha256";
export type GitRun = (args: readonly string[], options?: Parameters<GitProcess>[2]) => ReturnType<GitProcess>;
export type Read = (
	args: readonly string[],
	options?: Parameters<GitProcess>[2],
	acceptDifference?: boolean,
) => Promise<Buffer>;

export const historicalConfig = [
	"-c",
	"core.attributesFile=/dev/null",
	"-c",
	"core.commitGraph=false",
	"-c",
	"core.multiPackIndex=false",
];

export function gitOidPattern(format: GitObjectFormat) {
	return format === "sha1" ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/;
}

export function createHistoricalRead({
	read,
	signal,
	pin,
	format,
	objectFailure,
	storedEmptyBlob,
	invalidBlobData = objectFailure,
}: {
	read: Read;
	signal: AbortSignal;
	pin: RevisionPair;
	format: GitObjectFormat;
	objectFailure: () => Error;
	storedEmptyBlob?: string;
	invalidBlobData?: (message: string) => Error;
}): HistoricalRead {
	const validOid = gitOidPattern(format);

	function diff(
		{ format, context, maxStdoutBytes, text }: Omit<DiffOutput, "format"> & { format: DiffOutput["format"] | "raw" },
		command: readonly string[],
		revisions: readonly string[],
		paths: readonly string[],
		renames: boolean,
		input?: Buffer,
	) {
		const flags = format === "patch" ? ["--patch"] : [`--${format}`, "-z"];
		return read(
			[
				"-c",
				"diff.suppressBlankEmpty=false",
				"--literal-pathspecs",
				...command,
				"--no-ext-diff",
				"--no-textconv",
				"--no-color",
				"--no-relative",
				"--no-abbrev",
				"--ignore-submodules=none",
				"--submodule=short",
				// Inventory preserves changed object pairs, even when Git omits
				// CR-only differences from its textual diff output.
				...(format === "raw" ? [] : ["--ignore-cr-at-eol"]),
				"--diff-algorithm=myers",
				"--indent-heuristic",
				"--inter-hunk-context=0",
				"--output-indicator-new=+",
				"--output-indicator-old=-",
				"--output-indicator-context= ",
				"--src-prefix=a/",
				"--dst-prefix=b/",
				"-O/dev/null",
				...(renames ? ["--find-renames=50%", "-l1000"] : ["--no-renames"]),
				...(text ? ["--text"] : []),
				...flags,
				...(context === undefined ? [] : [`--unified=${context}`]),
				...revisions,
				"--",
				...paths,
			],
			{ maxStdoutBytes, input },
			input !== undefined,
		);
	}

	async function compareBlobs({ base = storedEmptyBlob, head = storedEmptyBlob }: BlobPair, options: DiffOutput) {
		signal.throwIfAborted();
		if ((base !== undefined && !validOid.test(base)) || (head !== undefined && !validOid.test(head))) {
			throw invalidBlobData("Invalid pinned Git blob IDs");
		}
		if (base && head) return { bytes: await diff(options, ["diff"], [base, head], [], false) };
		const oid = base ?? head;
		if (!oid) return { bytes: Buffer.alloc(0) };

		// A local store need not contain the empty blob. Feed the one present side
		// to Git without writing an object or allowing checkout attributes.
		const input = await read(["cat-file", "blob", oid], { maxStdoutBytes: gitInputLimit });
		const paths = base ? ["-", "/dev/null"] : ["/dev/null", "-"];
		return { bytes: await diff(options, ["diff", "--no-index"], [], paths, false, input), paths };
	}

	return {
		async blobSizes(oids) {
			signal.throwIfAborted();
			if (!oids.length) return [];
			if (!oids.every((oid) => validOid.test(oid))) throw invalidBlobData("Invalid pinned Git blob IDs");
			const result = await read(["cat-file", "--batch-check=%(objecttype) %(objectsize)"], {
				input: Buffer.from(`${oids.join("\n")}\n`),
				maxStdoutBytes: 4 * 1024 * 1024,
			});
			const lines = result.toString("utf8").split("\n");
			if (lines.pop() !== "" || lines.length !== oids.length) throw objectFailure();
			return lines.map((line) => {
				const match = /^blob ([0-9]+)$/.exec(line);
				const size = Number(match?.[1]);
				if (!Number.isSafeInteger(size)) throw objectFailure();
				return size;
			});
		},
		async blobContent(oid, maxStdoutBytes = gitInputLimit, readSignal) {
			signal.throwIfAborted();
			readSignal?.throwIfAborted();
			if (!validOid.test(oid)) throw invalidBlobData("Invalid pinned Git blob ID");
			return read(["cat-file", "blob", oid], { maxStdoutBytes, signal: readSignal });
		},
		diff: ({ paths = [], renames = true, ...options }) =>
			pin.base === null
				? diff(options, ["diff-tree", "--root", "--no-commit-id", "-r"], [pin.head], paths, renames)
				: diff(options, ["diff"], [pin.base, pin.head], paths, renames),
		async blobStatistics({ base, head, maxStdoutBytes }) {
			const { bytes, paths } = await compareBlobs({ base, head }, { format: "numstat", maxStdoutBytes });
			if (!bytes.length) return { added: 0, removed: 0, binary: false };
			// Git frames the pair with an empty pathname, followed by two OIDs or no-index paths.
			const record = /^([0-9]+|-)\t([0-9]+|-)\t\0([^\0]+)\0([^\0]+)\0$/.exec(bytes.toString("latin1"));
			const invalid = () => invalidBlobData("The pinned Git revision change records are unavailable");
			if (!record || bytes.at(-1) !== 0 || (record[1] === "-") !== (record[2] === "-")) throw invalid();
			const validPair = paths
				? record[3] === paths[0] && record[4] === paths[1]
				: validOid.test(record[3] ?? "") && validOid.test(record[4] ?? "");
			if (!validPair) throw invalid();
			const binary = record[1] === "-";
			const added = binary ? 0 : Number(record[1]);
			const removed = binary ? 0 : Number(record[2]);
			if (!Number.isSafeInteger(added) || !Number.isSafeInteger(removed)) throw invalid();
			return { added, removed, binary };
		},
		async diffBlobs({ base, head, ...options }) {
			return (await compareBlobs({ base, head }, { ...options, format: "patch" })).bytes;
		},
	};
}

export async function withHistoricalScope<T>(
	callerSignal: AbortSignal,
	bindRun: (signal: AbortSignal) => GitRun,
	objectFailure: () => Error,
	closeError: () => Error,
	use: (read: Read, signal: AbortSignal) => Promise<T>,
): Promise<T> {
	callerSignal.throwIfAborted();
	const controller = new AbortController();
	const signal = AbortSignal.any([callerSignal, controller.signal]);
	const run = bindRun(signal);
	const pending = new Set<Promise<Buffer>>();

	const read: Read = (args, options, acceptDifference = false) => {
		const operation = (async () => {
			const effectiveSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
			effectiveSignal.throwIfAborted();
			try {
				const result = await run(args, { ...options, signal: effectiveSignal });
				effectiveSignal.throwIfAborted();
				if (result.code === 0 || (acceptDifference && result.code === 1)) return result.stdout;
			} catch (error) {
				effectiveSignal.throwIfAborted();
				if (error instanceof GitOutputLimitError) throw error;
			}
			throw objectFailure();
		})();
		pending.add(operation);
		operation.then(
			() => pending.delete(operation),
			() => pending.delete(operation),
		);
		return operation;
	};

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
				return use(read, signal);
			}),
			cancelled,
		]);
		signal.throwIfAborted();
		return result;
	} finally {
		signal.removeEventListener("abort", abort);
		controller.abort(closeError());
		await Promise.allSettled([...pending]);
	}
}
