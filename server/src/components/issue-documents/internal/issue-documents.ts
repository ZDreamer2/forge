import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { isLiteralWorkspacePath } from "../../../lib/workspace-path/index.ts";
import {
	OutsideLiveRepositoryScope,
	type RepositoryResolution,
	requireLiveRepositoryScope,
} from "../../workspace-repositories/index.ts";

import { parseRoadmap, type RoadmapStructure } from "./parse-roadmap.ts";

type Issue = { id: string | null; forgeDirectory: string };
type IssueDocumentContext =
	| { status: "selected"; issue: Issue; stale: boolean }
	| { status: "none" | "unavailable"; issue: null; stale: boolean };

type IssueDocumentUnreadableReason = "too_large" | "binary" | "encoding" | "not_regular" | "unsafe" | "unreadable";
export type IssueDocument =
	| { status: "available"; path: string; content: string }
	| { status: "missing"; path: string }
	| { status: "unreadable"; path: string; reason: "too_large"; limitBytes: number }
	| { status: "unreadable"; path: string; reason: Exclude<IssueDocumentUnreadableReason, "too_large"> };
export type IssueRoadmapDocument =
	| Exclude<IssueDocument, { status: "available" }>
	| { status: "available"; path: string; content: string; structure: RoadmapStructure };
export type CurrentIssueDocuments =
	| {
			status: "available";
			issue: Issue;
			stale: boolean;
			documents: { roadmap: IssueRoadmapDocument; spec: IssueDocument };
	  }
	| { status: "unlistable"; issue: Issue; stale: boolean; documents: null }
	| { status: "none" | "unavailable"; issue: null; stale: boolean; documents: null };

const limitBytes = 1024 * 1024;
type Deps = { root: string; repositories: readonly RepositoryResolution[] };

function code(error: unknown) {
	return error instanceof Error && "code" in error ? String(error.code) : "";
}
function refused(error: unknown) {
	return (
		error instanceof OutsideLiveRepositoryScope ||
		["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ESTALE", "ENAMETOOLONG", "EISDIR"].includes(code(error))
	);
}
function unchanged(before: Stats, after: Stats) {
	return (
		after.isFile() &&
		before.dev === after.dev &&
		before.ino === after.ino &&
		before.size === after.size &&
		before.ctimeMs === after.ctimeMs &&
		before.mtimeMs === after.mtimeMs
	);
}

export function createIssueDocuments({ root, repositories }: Deps) {
	async function checkDirectory(directory: string, signal: AbortSignal) {
		await requireLiveRepositoryScope(root, repositories, directory, signal, { allowParticipantRoot: true });
		// Scope traversal stops at links. O_NOFOLLOW only protects the last component.
		let ancestor = root;
		for (const part of relative(root, directory).split(sep).filter(Boolean)) {
			ancestor = resolve(ancestor, part);
			signal.throwIfAborted();
			if (!(await lstat(ancestor)).isDirectory() || (await realpath(ancestor)) !== ancestor)
				throw new OutsideLiveRepositoryScope("Invalid issue directory");
		}
		signal.throwIfAborted();
	}

	async function document(directory: string, name: string, signal: AbortSignal): Promise<IssueDocument> {
		const target = resolve(directory, name);
		const path = relative(root, target).split(sep).join("/");
		const unreadable = (reason: Exclude<IssueDocumentUnreadableReason, "too_large">): IssueDocument => ({
			status: "unreadable",
			path,
			reason,
		});
		const large = { status: "unreadable", path, reason: "too_large", limitBytes } as const;
		await checkDirectory(directory, signal);
		let before: Stats | undefined;
		try {
			before = await lstat(target);
		} catch (error) {
			signal.throwIfAborted();
			if (code(error) === "ENAMETOOLONG") return unreadable("unreadable");
			if (code(error) !== "ENOENT") throw error;
		}
		// Even absent leaves can be reserved by a missing repository declaration.
		try {
			await requireLiveRepositoryScope(root, repositories, target, signal);
		} catch (error) {
			signal.throwIfAborted();
			if (!refused(error)) throw error;
			// Scope probes .git inside directories, which can lack search permission.
			if (before?.isDirectory() && ["EACCES", "EPERM"].includes(code(error))) return unreadable("not_regular");
			return unreadable("unsafe");
		}
		if (!before) return { status: "missing", path };
		if (before.isSymbolicLink()) return unreadable("unsafe");
		if (!before.isFile()) return unreadable("not_regular");
		if (before.size > limitBytes) return large;
		try {
			const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
			try {
				if (!unchanged(before, await file.stat())) return unreadable("unreadable");
				// Reserve one byte beyond the observed size to detect growth without following it.
				const bytes = Buffer.alloc(before.size + 1);
				let size = 0;
				while (size < bytes.length) {
					signal.throwIfAborted();
					const { bytesRead } = await file.read(bytes, size, bytes.length - size, null);
					if (!bytesRead) break;
					size += bytesRead;
				}
				await checkDirectory(directory, signal);
				await requireLiveRepositoryScope(root, repositories, target, signal);
				if (size !== before.size || !unchanged(before, await lstat(target))) return unreadable("unreadable");
				const content = bytes.subarray(0, size);
				if (content.includes(0)) return unreadable("binary");
				try {
					return {
						status: "available",
						path,
						content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content),
					};
				} catch (error) {
					if (!(error instanceof TypeError)) throw error;
					return unreadable("encoding");
				}
			} finally {
				await file.close();
			}
		} catch (error) {
			signal.throwIfAborted();
			if (!refused(error)) throw error;
			return unreadable(
				error instanceof OutsideLiveRepositoryScope || code(error) === "ELOOP" ? "unsafe" : "unreadable",
			);
		}
	}
	return {
		async read(context: IssueDocumentContext, signal: AbortSignal): Promise<CurrentIssueDocuments> {
			signal.throwIfAborted();
			const { issue, stale } = context;
			if (!issue) return { status: context.status, issue, stale, documents: null };
			const unlistable = { status: "unlistable", issue, stale, documents: null } as const;
			if (issue.forgeDirectory !== "." && !isLiteralWorkspacePath(issue.forgeDirectory)) return unlistable;
			const directory = resolve(root, issue.forgeDirectory);
			try {
				const file = await document(directory, "IssueRoadmap.md", signal);
				const spec = await document(directory, "IssueSpec.md", signal);
				await checkDirectory(directory, signal);
				const roadmap = file.status === "available" ? { ...file, structure: parseRoadmap(file.content) } : file;
				return { status: "available", issue, stale, documents: { roadmap, spec } };
			} catch (error) {
				signal.throwIfAborted();
				if (!refused(error)) throw error;
				return unlistable;
			}
		},
	};
}
