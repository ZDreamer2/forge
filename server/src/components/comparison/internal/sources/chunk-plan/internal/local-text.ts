import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
	OutsideLiveRepositoryScope,
	type RepositoryResolution,
	requireLiveRepositoryScope,
} from "../../../../../workspace-repositories/index.ts";
import { SourceForbiddenError } from "../../../source-errors.ts";
import { ordinaryPath } from "./parse-plan.ts";

export class EntryRefusal extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}
interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
}
const refusalCodes = new Set([
	"ENOENT",
	"ENOTDIR",
	"EACCES",
	"EPERM",
	"ELOOP",
	"EISDIR",
	"EMFILE",
	"ENFILE",
	"ESTALE",
	"ENAMETOOLONG",
]);
function missing(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}
export function recognizedRefusal(error: unknown, signal: AbortSignal): EntryRefusal | undefined {
	signal.throwIfAborted();
	if (error instanceof EntryRefusal) return error;
	if (error instanceof SourceForbiddenError)
		return new EntryRefusal("forbidden", "Path does not participate in the workspace");
	if (error instanceof Error && "code" in error && refusalCodes.has(String(error.code)))
		return new EntryRefusal("unreadable", "Ordinary local text is unavailable");
	return undefined;
}

export function createLocalText(deps: Deps) {
	const root = resolve(deps.root);
	async function location(path: string, signal: AbortSignal) {
		signal.throwIfAborted();
		if (!ordinaryPath(path)) throw new SourceForbiddenError("Path does not participate");
		const target = resolve(root, path);
		const repo = await requireLiveRepositoryScope(root, deps.repositories, target, signal).catch((error) => {
			if (error instanceof OutsideLiveRepositoryScope) throw new SourceForbiddenError(error.message);
			throw error;
		});
		let ancestor = root;
		let absentAncestor = false;
		for (const part of relative(root, target).split(sep).slice(0, -1)) {
			ancestor = resolve(ancestor, part);
			if (absentAncestor) continue;
			try {
				const stat = await lstat(ancestor);
				signal.throwIfAborted();
				if (stat.isSymbolicLink() || !stat.isDirectory() || (await realpath(ancestor)) !== ancestor)
					throw new SourceForbiddenError("Path ancestor is not ordinary");
			} catch (error) {
				if (missing(error)) absentAncestor = true;
				else throw error;
			}
		}
		signal.throwIfAborted();
		return { target, repo };
	}
	async function read(path: string, limit: number, signal: AbortSignal) {
		const located = await location(path, signal);
		const stat = await lstat(located.target);
		signal.throwIfAborted();
		if (stat.isSymbolicLink()) throw new SourceForbiddenError("Path is a symbolic link");
		if (!stat.isFile()) throw new EntryRefusal("not_regular", "Baseline is not an ordinary file");
		if (stat.size > limit) throw new EntryRefusal("too_large", "Local text exceeds the acquisition limit");
		const file = await open(located.target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const current = await file.stat();
			if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino)
				throw new EntryRefusal("not_regular", "Baseline changed during acquisition");
			const chunks: Buffer[] = [];
			let size = 0;
			while (true) {
				signal.throwIfAborted();
				const chunk = Buffer.alloc(Math.min(65536, limit + 1 - size));
				const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
				signal.throwIfAborted();
				if (bytesRead === 0) break;
				size += bytesRead;
				if (size > limit) throw new EntryRefusal("too_large", "Local text exceeds the acquisition limit");
				chunks.push(chunk.subarray(0, bytesRead));
			}
			await location(path, signal);
			const after = await lstat(located.target);
			if (!after.isFile() || after.isSymbolicLink() || after.ino !== current.ino || after.dev !== current.dev)
				throw new EntryRefusal("not_regular", "Baseline changed during acquisition");
			const bytes = Buffer.concat(chunks, size);
			if (bytes.includes(0)) throw new EntryRefusal("binary", "Baseline contains NUL bytes");
			let text: string;
			try {
				text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
			} catch {
				throw new EntryRefusal("encoding", "Baseline is not valid UTF-8");
			}
			return { ...located, text };
		} finally {
			await file.close();
		}
	}
	async function absence(path: string, signal: AbortSignal) {
		const located = await location(path, signal);
		try {
			await lstat(located.target);
		} catch (error) {
			signal.throwIfAborted();
			if (missing(error)) return located;
			throw error;
		}
		throw new EntryRefusal("collision", "CREATE destination already exists");
	}
	return { read, absence };
}
