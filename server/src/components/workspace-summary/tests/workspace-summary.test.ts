import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { GitProcess } from "../../../lib/git/index.ts";
import { createWorkspaceSummary } from "../index.ts";

const root = await realpath(await mkdtemp(join(tmpdir(), "forge-summary-")));
after(() => rm(root, { recursive: true, force: true }));
const repositories = Array.from({ length: 6 }, (_, i) => ({
	path: `repo${i}`,
	status: "available" as const,
	gitRoot: join(root, `repo${i}`),
}));
await Promise.all(repositories.map((repo) => mkdir(join(repo.gitRoot, ".git"), { recursive: true })));
const read = { refresh: false, signal: new AbortController().signal };
const refresh = { ...read, refresh: true };
function result(stdout: string, code = 0) {
	return { code, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) };
}
function fixture(probe: GitProcess, size = 1, tracking?: GitProcess) {
	let time = 0;
	let timer: (() => void) | undefined;
	let repositoryReads = 0;
	const summary = createWorkspaceSummary({
		root,
		repositories: repositories.slice(0, size),
		now: () => time,
		setTimeout(callback, delay) {
			assert.equal(delay, 15000);
			assert.equal(timer, undefined);
			timer = callback;
			return callback;
		},
		clearTimeout(handle) {
			assert.equal(handle, timer);
			timer = undefined;
		},
		async git(cwd, args, options) {
			assert.equal(options?.localOnly, true);
			assert.equal(options.timeoutMs, 5000);
			assert.ok(options.signal);
			assert.ok(options.maxStdoutBytes && options.maxStdoutBytes <= 16384);
			if (args[1] === "--show-toplevel") {
				repositoryReads++;
				return result(`${cwd}\n`);
			}
			assert.equal(args[0], "--git-dir=.git");
			if (args[1] === "symbolic-ref") return result("refs/heads/topic\n");
			if (args[1] === "config") return tracking ? tracking(cwd, args.slice(1), options) : result("set\n");
			return probe(cwd, args.slice(1), options);
		},
	});
	return {
		...summary,
		repositoryReads: () => repositoryReads,
		setTime(value: number) {
			time = value;
		},
		expire() {
			assert.ok(timer);
			timer();
		},
		idle() {
			assert.equal(timer, undefined);
		},
	};
}

test("ordinary reads share the running scan, age from completion and expire on clock rollback", async () => {
	const gate = Promise.withResolvers<void>();
	let count = 0;
	const summary = fixture(async () => {
		await gate.promise;
		return result(`${++count}\n`);
	});
	summary.idle();
	assert.equal(summary.repositoryReads(), 0);
	const first = summary.readOutgoingCommits(read);
	const second = summary.readOutgoingCommits(read);
	summary.setTime(3000);
	gate.resolve();
	assert.equal((await first).observedAt, new Date(3000).toISOString());
	assert.equal((await second).max, 1);
	summary.setTime(17999);
	assert.equal((await summary.readOutgoingCommits(read)).max, 1);
	assert.equal(summary.repositoryReads(), 1);
	summary.setTime(18000);
	assert.equal((await summary.readOutgoingCommits(read)).max, 2);
	summary.setTime(17999);
	assert.equal((await summary.readOutgoingCommits(read)).max, 3);
	summary.idle();
	assert.equal((await fixture(async () => assert.fail(), 0).readOutgoingCommits(read)).max, 0);
});

test("refresh bursts share one subsequent scan; leaving a group cancels only its last subscription", async () => {
	let count = 0;
	const summary = fixture(async () => result(`${++count}\n`));
	const leave = new AbortController();
	const first = summary.readOutgoingCommits(refresh);
	const joining = summary.readOutgoingCommits({ ...read, signal: leave.signal });
	const dropped = summary.readOutgoingCommits({ ...refresh, signal: leave.signal });
	leave.abort();
	await Promise.all([assert.rejects(joining, /abort/i), assert.rejects(dropped, /abort/i)]);
	assert.equal((await first).max, 1);
	summary.idle();
	const burst = await Promise.all(
		[refresh, refresh, refresh, read].map((request) => summary.readOutgoingCommits(request)),
	);
	assert.deepEqual(
		burst.map((value) => value.max),
		[2, 3, 3, 2],
	);
	assert.equal((await summary.readOutgoingCommits(read)).max, 3);
});

test("walk failures, invalid counts and probe errors stay unknown; missing refs alone permit fallback", async () => {
	const oid = "a".repeat(64);
	const summary = fixture(
		async (cwd, args) => {
			const repo = cwd.slice(-1);
			if (args[0] === "rev-list") {
				if (repo === "0") throw new Error("Git command timed out");
				if (repo === "1") return result("-1\n");
				if (args[2] === `${oid}^{commit}..${oid}`) return result("4\n");
				return result("", 128);
			}
			if (args[0] === "for-each-ref") return result(`refs/remotes/origin/master ${oid}\n`, repo === "4" ? 128 : 0);
			switch (args.at(-1)) {
				case "HEAD^{commit}":
					return result(`${oid}\n`);
				case "@{u}^{commit}":
					return repo === "2" ? result(`${oid}\n`) : result("", 128);
				default:
					return result("", 1);
			}
		},
		6,
		async (cwd) => {
			const repo = Number(cwd.slice(-1));
			return repo < 3 ? result("set\n") : result("", repo === 3 ? 128 : 1);
		},
	);
	const observation = await summary.readOutgoingCommits(read);
	assert.equal(observation.max, 4);
	assert.deepEqual(observation.repositories, [
		...repositories.slice(0, 5).map(({ path }) => ({ path, status: "unavailable", reason: "unavailable" })),
		{ path: "repo5", status: "available", base: "origin-master", count: 4 },
	]);
});

test("empty tracking settings never reach Git's upstream revision parser", async () => {
	const revisions: string[] = [];
	const summary = fixture(
		async (_cwd, args) => {
			revisions.push(args.at(-1) ?? "");
			return result(`${"a".repeat(40)}\n`);
		},
		1,
		async () => result("\n"),
	);
	assert.deepEqual((await summary.readOutgoingCommits(read)).repositories, [
		{ path: "repo0", status: "unavailable", reason: "broken_upstream" },
	]);
	assert.deepEqual(revisions, ["HEAD^{commit}"]);
});

function blockedProbe() {
	const entered = Promise.withResolvers<AbortSignal>();
	const release = Promise.withResolvers<void>();
	let attempts = 0;
	const summary = fixture(async (_cwd, _args, options) => {
		if (++attempts > 1) return result("7\n");
		assert.ok(options?.signal);
		entered.resolve(options.signal);
		await release.promise;
		throw new Error("Git operation aborted");
	});
	return { ...summary, entered: entered.promise, release: release.resolve };
}

for (const queued of [true, false])
	test(`last disconnect drains before ${queued ? "queued refresh" : "new ordinary read"}`, async () => {
		const summary = blockedProbe();
		const client = new AbortController();
		const first = summary.readOutgoingCommits({ ...read, signal: client.signal });
		const signal = await summary.entered;
		const next = queued ? summary.readOutgoingCommits(refresh) : undefined;
		client.abort();
		await assert.rejects(first, /abort/i);
		assert.ok(signal.aborted);
		const later = next ?? summary.readOutgoingCommits(read);
		assert.equal(summary.repositoryReads(), 1);
		summary.release();
		assert.equal((await later).max, 7);
	});

test("shutdown rejects both groups and waits for Git cleanup", async () => {
	const summary = blockedProbe();
	const first = summary.readOutgoingCommits(read);
	const signal = await summary.entered;
	const pending = summary.readOutgoingCommits(refresh);
	const closing = summary.close();
	assert.equal(summary.close(), closing);
	assert.ok(signal.aborted);
	let drained = false;
	void closing.then(() => {
		drained = true;
	});
	await Promise.all([first, pending, summary.readOutgoingCommits(read)].map((p) => assert.rejects(p, /shutting down/)));
	assert.equal(drained, false);
	summary.release();
	await closing;
	summary.idle();
});

test("budget expiry drains all four workers, preserves completed entries and never caches the partial scan", async () => {
	const blocked = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let started = 0;
	let retry = false;
	const summary = fixture(async (cwd, _args, options) => {
		if (retry) return result("0\n");
		if (cwd === join(root, "repo1")) return result("5\n");
		if (++started === 4) blocked.resolve();
		assert.ok(options?.signal);
		await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
		if (cwd === join(root, "repo0")) await release.promise;
		throw new Error("Git operation aborted");
	}, 6);
	const first = summary.readOutgoingCommits(read);
	await blocked.promise;
	let settled = false;
	void first.then(() => {
		settled = true;
	});
	summary.expire();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(settled, false);
	release.resolve();
	const partial = await first;
	assert.equal(summary.repositoryReads(), 5);
	assert.equal(partial.max, 5);
	assert.deepEqual(
		partial.repositories.map((repo) => [repo.path, repo.status]),
		repositories.map(({ path }) => [path, path === "repo1" ? "available" : "unavailable"]),
	);
	retry = true;
	assert.equal((await summary.readOutgoingCommits(read)).max, 0);
});
