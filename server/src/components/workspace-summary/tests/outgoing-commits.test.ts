import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createGitProcess } from "../../../lib/git/index.ts";
import { resolveRepositories } from "../../workspace-repositories/index.ts";
import { createWorkspaceSummary } from "../index.ts";

async function fixture(t: TestContext) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "forge-outgoing-")));
	t.after(() => rm(root, { recursive: true, force: true }));
	const git = createGitProcess({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
	async function run(...args: string[]) {
		const result = await git(root, ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args]);
		assert.equal(result.code, 0, result.stderr.toString());
		return result.stdout.toString().trimEnd();
	}
	await run("init", "-q", "-b", "topic/v1.0");
	async function observe(...paths: string[]) {
		const repositories = await resolveRepositories(
			root,
			paths.map((path) => ({ path })),
			git,
		);
		const summary = createWorkspaceSummary({ root, repositories, git });
		t.after(() => summary.close());
		return async () => (await summary.readOutgoingCommits({ refresh: true, signal: t.signal })).repositories;
	}
	return { root, run, observe, git };
}

test("counts only outgoing history, respects broken upstreams and uses ordered remote-tracking fallbacks", async (t) => {
	const { root, run, observe } = await fixture(t);
	const read = await observe(".");
	async function available(base: string, count: number) {
		assert.deepEqual(await read(), [{ path: ".", status: "available", base, count }]);
	}
	async function unavailable(reason: string) {
		assert.deepEqual(await read(), [{ path: ".", status: "unavailable", reason }]);
	}

	await unavailable("unborn_head");
	await run("commit", "--allow-empty", "-qm", "common");
	const incoming = await run("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "incoming");
	await run("commit", "--allow-empty", "-qm", "local one");
	await run("commit", "--allow-empty", "-qm", "local two");
	await run("remote", "add", "origin", "../unused");
	await run("branch", "origin/main", "HEAD");
	await run("branch", "refs/remotes/origin/main", "HEAD");
	await unavailable("no_base");
	await run("update-ref", "refs/remotes/origin/main", "HEAD~2");
	await available("origin-main", 2);
	await run("update-ref", "refs/remotes/origin/master", "HEAD^");
	await run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/default");
	await available("origin-master", 1);
	const preferred = join(root, ".git/refs/remotes/origin/default");
	await writeFile(preferred, `${"a".repeat(40)}\n`);
	await unavailable("unavailable");
	await rm(preferred);
	await run("update-ref", "refs/remotes/origin/default", "HEAD");
	await available("origin-head", 0);

	const remote = "branch.topic/v1.0.remote";
	const merge = "branch.topic/v1.0.merge";
	await run("config", merge, "refs/heads/tracked");
	await available("origin-head", 0);
	await run("config", "--unset", merge);
	await run("config", remote, "origin");
	await available("origin-head", 0);
	await run("config", merge, "refs/heads/tracked");
	await run("update-ref", "refs/remotes/origin/tracked", incoming);
	await available("upstream", 2);
	const ahead = await run("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "ahead of local");
	await run("update-ref", "refs/remotes/origin/tracked", ahead);
	await available("upstream", 0);
	await run("update-ref", "-d", "refs/remotes/origin/tracked");
	await unavailable("broken_upstream");
	await run("config", remote, "");
	await run("config", merge, "");
	await unavailable("broken_upstream");
	await run("checkout", "-q", "--detach", "HEAD^");
	await available("origin-head", 0);
});

test("a declared alias can use local commits in a promisor repo but cannot fall back to the outer checkout", async (t) => {
	const { root, run, observe, git } = await fixture(t);
	const actual = join(root, "actual");
	await run("init", "-q", "-b", "topic", actual);
	await symlink(actual, join(root, "alias"));
	await run("-C", actual, "commit", "--allow-empty", "-qm", "base");
	await run("-C", actual, "update-ref", "refs/remotes/origin/main", "HEAD");
	await run("-C", actual, "commit", "--allow-empty", "-qm", "outgoing");
	await run("-C", actual, "config", "remote.origin.promisor", "true");
	const read = await observe("alias", ".");
	const outer = { path: ".", status: "unavailable", reason: "unborn_head" };
	assert.deepEqual(await read(), [{ path: "alias", status: "available", base: "origin-main", count: 1 }, outer]);

	const lost = { path: "alias", status: "unavailable", reason: "unavailable" };
	await run("-C", actual, "config", "remote.origin.promisor", "false");
	const tip = await run("-C", actual, "rev-parse", "HEAD");
	const topic = join(actual, ".git/refs/heads/topic");
	await writeFile(topic, `${"a".repeat(40)}\n`);
	assert.deepEqual(await read(), [lost, outer]);
	await writeFile(topic, `${tip}\n`);
	const racing = createWorkspaceSummary({
		root,
		repositories: [{ path: "alias", status: "available", gitRoot: actual }],
		async git(cwd, args, options) {
			const result = await git(cwd, args, options);
			if (args.includes("--show-toplevel") && !result.code) await rm(join(actual, ".git"), { recursive: true });
			return result;
		},
	});
	const observation = await racing.readOutgoingCommits({ refresh: false, signal: t.signal });
	assert.deepEqual(observation.repositories, [lost]);
	assert.equal(observation.max, null);
	await racing.close();
	assert.deepEqual(await read(), [lost, outer]);
	await rm(actual, { recursive: true });
	assert.deepEqual(await read(), [lost, outer]);
});
