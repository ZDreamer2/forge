import type { GitProcess, GitResult } from "../../../lib/git/index.ts";
import { type RepositoryResolution, requireLiveRepositoryRoot } from "../../workspace-repositories/index.ts";

const fallbacks = [
	["origin-head", "refs/remotes/origin/HEAD"],
	["origin-master", "refs/remotes/origin/master"],
	["origin-main", "refs/remotes/origin/main"],
] as const;

export type OutgoingRepository =
	| {
			readonly path: string;
			readonly status: "available";
			readonly count: number;
			readonly base: "upstream" | (typeof fallbacks)[number][0];
	  }
	| {
			readonly path: string;
			readonly status: "unavailable";
			readonly reason: "broken_upstream" | "no_base" | "unborn_head" | "unavailable";
	  };

type Probe = (...args: string[]) => Promise<GitResult>;

function count(result: GitResult): number {
	const text = result.stdout.toString();
	if (result.code !== 0 || !/^\d+\n$/.test(text) || !Number.isSafeInteger(Number(text)))
		throw new Error("Invalid outgoing commit count");
	return Number(text);
}

async function commit(run: Probe, ref: "HEAD" | "@{u}"): Promise<string | null> {
	const result = await run("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
	// An unresolved upstream can make Git exit 128 even with --quiet.
	if (result.code === 1 || (ref === "@{u}" && result.code === 128)) return null;
	const text = result.stdout.toString();
	if (result.code !== 0 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?\n$/.test(text))
		throw new Error("Invalid commit resolution");
	return text.slice(0, -1);
}

async function currentBranch(run: Probe): Promise<string | null> {
	const result = await run("symbolic-ref", "-q", "HEAD");
	if (result.code === 1) return null;
	const ref = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
	const branch = /^refs\/heads\/([^\p{Cc} ]+)\n$/u.exec(ref)?.[1];
	if (result.code !== 0 || !branch) throw new Error("Invalid symbolic HEAD");
	return branch;
}

async function trackingSetting(run: Probe, key: string, option: "--get" | "--get-all") {
	const result = await run("config", option, "--", key);
	if (result.code === 1) return "missing";
	if (result.code !== 0) throw new Error("Could not inspect branch configuration");
	// Git uses the last remote and the first merge target for @{u}.
	return result.stdout.toString().startsWith("\n") ? "empty" : "set";
}

async function trackingState(run: Probe) {
	const branch = await currentBranch(run);
	if (!branch) return "detached";
	const remote = await trackingSetting(run, `branch.${branch}.remote`, "--get");
	if (remote === "missing") return "unconfigured";
	const merge = await trackingSetting(run, `branch.${branch}.merge`, "--get-all");
	if (merge === "missing") return "unconfigured";
	// Git 2.56.1 can crash resolving @{u} with empty tracking settings. They still prohibit fallback.
	return remote === "empty" || merge === "empty" ? "broken" : "configured";
}

export async function observeRepository(
	deps: { root: string; repositories: readonly RepositoryResolution[]; git: GitProcess },
	path: string,
	signal: AbortSignal,
): Promise<OutgoingRepository> {
	const git: GitProcess = async (cwd, args, options) => {
		signal.throwIfAborted();
		const result = await deps.git(cwd, args, {
			...options,
			signal,
			localOnly: true,
			timeoutMs: 5_000,
			maxStdoutBytes: 4096,
		});
		signal.throwIfAborted();
		return result;
	};
	const unavailable = { path, status: "unavailable", reason: "unavailable" } as const;
	try {
		const root = await requireLiveRepositoryRoot(deps.root, deps.repositories, path, git, signal, {
			allowDeclaredAlias: true,
		});
		// Do not rediscover an enclosing checkout if the marker disappears between commands.
		const run: Probe = (...args) => git(root, ["--git-dir=.git", ...args]);
		const tracking = await trackingState(run);
		if (tracking === "configured") {
			const upstream = await run("rev-list", "--count", "@{u}^{commit}..HEAD^{commit}");
			if (upstream.code === 0) return { path, status: "available", base: "upstream", count: count(upstream) };
		}

		const head = await commit(run, "HEAD");
		if (!head) {
			if (tracking === "detached") return unavailable;
			const raw = await run("rev-parse", "--verify", "--quiet", "HEAD");
			if (raw.code !== 1 || raw.stderr.length) return unavailable;
			return { path, status: "unavailable", reason: "unborn_head" };
		}
		// With two resolvable endpoints the failure was in the walk, not in choosing a base.
		if (tracking === "configured" && (await commit(run, "@{u}"))) return unavailable;
		if (tracking === "configured" || tracking === "broken")
			return { path, status: "unavailable", reason: "broken_upstream" };

		// Revision parsing can match a similarly named local branch and conflate a missing
		// ref with an unreadable object. Select the exact ref first, then require its commit.
		const refs = await run("for-each-ref", "--format=%(refname) %(objectname)", ...fallbacks.map(([, ref]) => ref));
		if (refs.code !== 0 || refs.stderr.length) return unavailable;
		const lines = refs.stdout.toString().split("\n");
		for (const [base, ref] of fallbacks) {
			const line = lines.find((value) => value.startsWith(`${ref} `));
			if (!line) continue;
			const oid = line.slice(ref.length + 1);
			if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) return unavailable;
			const result = await run("rev-list", "--count", `${oid}^{commit}..${head}`);
			return { path, status: "available", base, count: count(result) };
		}
		return { path, status: "unavailable", reason: "no_base" };
	} catch {
		signal.throwIfAborted();
		return unavailable;
	}
}
