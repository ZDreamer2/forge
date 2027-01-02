import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { type GitProcess, gitFailure } from "../../../../../../lib/git/index.ts";
import {
	inside,
	type RepositoryResolution,
	repositoryExclusions,
} from "../../../../../workspace-repositories/index.ts";

export async function readBoundedRegularFile(
	target: string,
	expected: { readonly ino: number; readonly dev: number },
	limitBytes: number,
	signal?: AbortSignal,
): Promise<Buffer | null> {
	signal?.throwIfAborted();
	const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const actual = await handle.stat();
		if (!actual.isFile() || actual.ino !== expected.ino || actual.dev !== expected.dev)
			throw new Error("Current side changed kind");
		if (actual.size > limitBytes) return null;
		const chunks: Buffer[] = [];
		let total = 0;
		const chunk = Buffer.allocUnsafe(Math.min(65536, Math.max(1024, actual.size + 1)));
		while (true) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, limitBytes - total + 1), null);
			signal?.throwIfAborted();
			if (bytesRead === 0) break;
			total += bytesRead;
			if (total > limitBytes) return null;
			chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
		}
		return Buffer.concat(chunks, total);
	} finally {
		await handle.close();
	}
}

function absent(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}
interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
}
export async function validateRepositoryIdentity(
	deps: Pick<Deps, "root" | "git">,
	repository: Extract<RepositoryResolution, { status: "available" }>,
	signal?: AbortSignal,
) {
	const participant = resolve(deps.root, repository.path);
	if ((await realpath(participant)) !== participant || (await realpath(repository.gitRoot)) !== repository.gitRoot)
		throw new Error("Participating repository location changed");
	signal?.throwIfAborted();
	const probe = await deps.git(participant, ["rev-parse", "--path-format=absolute", "--show-toplevel"], { signal });
	signal?.throwIfAborted();
	if (probe.code !== 0) throw gitFailure("repository identity", probe);
	if (!probe.stdout.equals(Buffer.from(`${repository.gitRoot}\n`)))
		throw new Error("Participating repository Git root changed");
}

export function createCurrentPath(deps: Deps) {
	return async (
		repository: Extract<RepositoryResolution, { status: "available" }>,
		path: string,
		signal?: AbortSignal,
	) => {
		const observe = async (path: string) => {
			signal?.throwIfAborted();
			const stat = await lstat(path);
			signal?.throwIfAborted();
			return stat;
		};
		const canonical = async (path: string) => {
			signal?.throwIfAborted();
			const result = await realpath(path);
			signal?.throwIfAborted();
			return result;
		};
		if ((await canonical(deps.root)) !== deps.root || !(await observe(deps.root)).isDirectory())
			throw new Error("Workspace location changed");
		signal?.throwIfAborted();
		const participant = resolve(deps.root, repository.path);
		const target = resolve(deps.root, path);
		if (!inside(deps.root, target) || !inside(participant, target) || target === participant)
			throw new Error("File is outside source bounds");
		const parts = relative(deps.root, target).split(sep);
		if (parts.some((part) => !part || part === ".." || part === "." || part.toLowerCase() === ".git"))
			throw new Error("File is outside source bounds");
		const exclusions = repositoryExclusions(deps.root, repository.path, participant, deps.repositories);
		if (exclusions.some((path) => inside(path, target))) throw new Error("File crosses a repository boundary");
		let current = deps.root;
		for (const part of parts.slice(0, -1)) {
			current = resolve(current, part);
			if (!(await observe(current)).isDirectory()) throw new Error("File ancestor is not an ordinary directory");
			if (inside(participant, current) && current !== participant) {
				try {
					await observe(resolve(current, ".git"));
				} catch (error) {
					if (absent(error)) continue;
					throw error;
				}
				throw new Error("File crosses an undeclared repository boundary");
			}
		}
		await validateRepositoryIdentity(deps, repository, signal);
		return { target, stat: await observe(target) };
	};
}
