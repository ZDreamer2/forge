import { isUtf8 } from "node:buffer";
import { lstat, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isLiteralWorkspacePath } from "../../../lib/workspace-path/index.ts";

export type IssueChoices = {
	status: "available" | "unavailable";
	plansDirectory: string | null;
	entries: { forgeDirectory: string }[];
};

type Deps = { root: string; developer: string | undefined; entryLimit?: number };

function unavailable(error: unknown): boolean {
	return (
		error instanceof Error &&
		"code" in error &&
		["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ESTALE", "ENAMETOOLONG"].includes(String(error.code))
	);
}

export function createIssueChoices({ root, developer, entryLimit = 4096 }: Deps) {
	const plansDirectory =
		developer?.isWellFormed() && !developer.includes("/") && isLiteralWorkspacePath(`plans/${developer}`)
			? `plans/${developer}`
			: null;

	async function ordinaryDirectory(path: string, signal: AbortSignal): Promise<boolean> {
		try {
			let ancestor = root;
			for (const part of ["", ...path.split("/")]) {
				signal.throwIfAborted();
				ancestor = join(ancestor, part);
				const metadata = await lstat(ancestor);
				signal.throwIfAborted();
				if (!metadata.isDirectory()) return false;
			}
			const canonical = await realpath(ancestor);
			signal.throwIfAborted();
			return canonical === ancestor;
		} catch (error) {
			signal.throwIfAborted();
			if (!unavailable(error)) throw error;
			return false;
		}
	}

	async function canSelect(forgeDirectory: string, signal: AbortSignal): Promise<boolean> {
		signal.throwIfAborted();
		return (
			plansDirectory !== null &&
			forgeDirectory.isWellFormed() &&
			forgeDirectory.startsWith(`${plansDirectory}/`) &&
			forgeDirectory.split("/").length === 3 &&
			isLiteralWorkspacePath(forgeDirectory) &&
			(await ordinaryDirectory(forgeDirectory, signal))
		);
	}

	return {
		canSelect,
		async list(signal: AbortSignal): Promise<IssueChoices> {
			signal.throwIfAborted();
			const empty = { status: "unavailable" as const, plansDirectory, entries: [] };
			if (!plansDirectory || !(await ordinaryDirectory(plansDirectory, signal))) return empty;
			const paths: string[] = [];
			try {
				// Node supports raw names even though OpenDirOptions omits the buffer encoding.
				const directory = await opendir(join(root, plansDirectory), { encoding: "buffer" as BufferEncoding });
				let count = 0;
				for await (const entry of directory) {
					signal.throwIfAborted();
					if (++count > entryLimit) break;
					const name: unknown = entry.name;
					if (!entry.isDirectory() || !Buffer.isBuffer(name) || !isUtf8(name)) continue;
					const path = `${plansDirectory}/${name.toString("utf8")}`;
					if (await canSelect(path, signal)) paths.push(path);
				}
				signal.throwIfAborted();
				if (count > entryLimit || !(await ordinaryDirectory(plansDirectory, signal))) return empty;
			} catch (error) {
				signal.throwIfAborted();
				if (!unavailable(error)) throw error;
				return empty;
			}
			return {
				status: "available",
				plansDirectory,
				entries: paths.sort().map((forgeDirectory) => ({ forgeDirectory })),
			};
		},
	};
}
