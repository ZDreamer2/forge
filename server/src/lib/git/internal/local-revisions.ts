import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	createHistoricalRead,
	type GitObjectFormat,
	type GitRun,
	gitOidPattern,
	type HistoricalRead,
	historicalConfig,
	type RevisionPair,
	withHistoricalScope,
} from "./historical-read.ts";
import { GitOutputLimitError, type GitProcess, preflightRepository } from "./process.ts";

export class LocalRevisionError extends Error {}
export type LocalRevisionPin = RevisionPair;
type RequestedRevisions = { mode: "single"; commit: string } | { mode: "range"; base: string; head: string };
type LocalObjects = { path: string; format: GitObjectFormat };

const unavailable = () => new LocalRevisionError("The local Git revisions are unavailable");
const missingObject = () => new LocalRevisionError("A required object in the local Git revisions is unavailable");

export function createLocalRevisions({ git, scratchRoot = tmpdir() }: { git: GitProcess; scratchRoot?: string }) {
	const localGit: GitProcess = (cwd, args, options) =>
		git(cwd, args, { ...options, revisionScope: true, localOnly: true });

	async function locateObjects(checkout: string, signal: AbortSignal): Promise<LocalObjects> {
		signal.throwIfAborted();
		try {
			const result = await localGit(
				checkout,
				["rev-parse", "--path-format=absolute", "--git-path", "objects", "--show-object-format"],
				{ signal, maxStdoutBytes: 8192 },
			);
			const location = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
			// Only the final object-format record is line-framed. The path can contain newlines.
			const match = /^([^\0]+)\n(sha1|sha256)\n$/.exec(location);
			const path = match?.[1];
			const format = match?.[2];
			if (result.code !== 0 || !path || !isAbsolute(path) || (format !== "sha1" && format !== "sha256")) {
				throw unavailable();
			}
			await preflightRepository(localGit, checkout, signal, path);
			signal.throwIfAborted();
			return { path, format };
		} catch (error) {
			signal.throwIfAborted();
			if (error instanceof GitOutputLimitError || error instanceof LocalRevisionError) throw error;
			throw unavailable();
		}
	}

	async function resolve(
		checkout: string,
		requested: RequestedRevisions,
		signal: AbortSignal,
	): Promise<LocalRevisionPin> {
		const { format } = await locateObjects(checkout, signal);
		const validOid = gitOidPattern(format);
		const read = async (args: readonly string[], maxStdoutBytes?: number) => {
			signal.throwIfAborted();
			try {
				const result = await localGit(checkout, args, { signal, maxStdoutBytes });
				signal.throwIfAborted();
				if (result.code === 0) return result.stdout;
			} catch (error) {
				signal.throwIfAborted();
				if (error instanceof GitOutputLimitError) throw error;
			}
			throw unavailable();
		};
		async function oidFor(revision: string) {
			const bytes = await read(["rev-parse", "--verify", "--end-of-options", revision], 128);
			const value = bytes.toString("latin1");
			const oid = value.slice(0, -1);
			if (!value.endsWith("\n") || !validOid.test(oid)) throw unavailable();
			return oid;
		}
		async function commitFor(expression: string) {
			// A peel suffix belongs on the resolved object. For example, :/ starts
			// a message search whose search text can itself contain a peel suffix.
			return oidFor(`${await oidFor(expression)}^{commit}`);
		}

		if (requested.mode === "range") {
			const base = await commitFor(requested.base);
			const head = await commitFor(requested.head);
			return { base, head };
		}
		const head = await commitFor(requested.commit);
		// Revision traversal respects shallow boundaries and grafts. The immutable
		// commit header identifies a true root even when the first parent is missing.
		const commit = await read(["cat-file", "commit", head]);
		const end = commit.indexOf("\n\n");
		if (end < 0) throw unavailable();
		const parentLine = commit
			.subarray(0, end)
			.toString("latin1")
			.split("\n")
			.find((line) => line.startsWith("parent "));
		const base = parentLine?.slice("parent ".length) ?? null;
		if (base !== null) {
			if (!validOid.test(base) || !(await read(["cat-file", "-t", base], 128)).equals(Buffer.from("commit\n"))) {
				throw missingObject();
			}
		}
		return { base, head };
	}

	async function withScope<T>(
		checkout: string,
		pin: LocalRevisionPin,
		signal: AbortSignal,
		use: (read: HistoricalRead) => Promise<T>,
	): Promise<T> {
		const { path, format } = await locateObjects(checkout, signal);
		const validOid = gitOidPattern(format);
		if (!validOid.test(pin.head) || (pin.base !== null && !validOid.test(pin.base))) throw unavailable();

		const metadata = await createMetadata(scratchRoot, format, signal);
		try {
			return await withHistoricalScope(
				signal,
				(scopeSignal): GitRun =>
					(args, options) =>
						localGit(metadata, ["--git-dir=.", ...historicalConfig, ...args], {
							...options,
							signal: options?.signal ?? scopeSignal,
							objectDirectory: path,
						}),
				missingObject,
				() => new LocalRevisionError("The local Git scope has closed"),
				async (read, scopeSignal) => {
					const revisions = pin.base === null || pin.base === pin.head ? [pin.head] : [pin.base, pin.head];
					const checks = revisions.map((oid) => `${oid}\n${oid}^{tree}\n`).join("");
					const types = await read(["cat-file", "--batch-check=%(objecttype)"], {
						input: Buffer.from(checks),
						maxStdoutBytes: 1024,
					});
					if (types.toString("latin1") !== "commit\ntree\n".repeat(revisions.length)) throw missingObject();
					return use(createHistoricalRead({ read, signal: scopeSignal, pin, format, objectFailure: missingObject }));
				},
			);
		} finally {
			await removeMetadata(metadata, signal);
		}
	}

	return { resolve, withScope };
}

async function createMetadata(scratchRoot: string, format: GitObjectFormat, signal: AbortSignal) {
	signal.throwIfAborted();
	let directory: string | undefined;
	try {
		directory = await mkdtemp(join(scratchRoot, "forge-local-revisions-"));
		// Bare metadata excludes checkout, index and repository-local attributes.
		// Git reads objects from the declared repository through an explicit override.
		await mkdir(join(directory, "refs"));
		await writeFile(join(directory, "HEAD"), "ref: refs/heads/forge\n");
		await writeFile(
			join(directory, "config"),
			format === "sha1"
				? "[core]\n\trepositoryformatversion = 0\n\tbare = true\n"
				: "[core]\n\trepositoryformatversion = 1\n\tbare = true\n[extensions]\n\tobjectFormat = sha256\n",
		);
		return directory;
	} catch {
		if (directory) await removeMetadata(directory, signal);
		signal.throwIfAborted();
		throw unavailable();
	}
}

async function removeMetadata(directory: string, signal: AbortSignal) {
	try {
		await rm(directory, { recursive: true, force: true });
	} catch {
		signal.throwIfAborted();
		throw new LocalRevisionError("Local Git metadata cleanup failed");
	}
}
