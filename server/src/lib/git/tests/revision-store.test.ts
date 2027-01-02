import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
	createGitProcess,
	createRevisionStore,
	GitOutputLimitError,
	type GitProcess,
	type RevisionLease,
	type RevisionScope,
	RevisionStoreError,
} from "../index.ts";

const gitEnvironment = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};
const git = createGitProcess(gitEnvironment);

function setupGit(root: string, ...args: string[]): string {
	return execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], {
		env: gitEnvironment,
		encoding: "utf8",
	}).trimEnd();
}

async function commit(root: string, contents: string | Buffer): Promise<string> {
	await writeFile(join(root, "file.txt"), contents);
	setupGit(root, "add", "--", "file.txt");
	setupGit(root, "commit", "-qm", "fixture contents");
	return setupGit(root, "rev-parse", "HEAD");
}

async function fixture(t: TestContext, contents: string | Buffer = "head\n") {
	const root = await mkdtemp(join(tmpdir(), "forge-revision-store-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const upstream = join(root, "upstream");
	const checkout = join(root, "checkout");
	const scratchRoot = join(root, "scratch");
	await mkdir(upstream);
	await mkdir(scratchRoot);
	setupGit(upstream, "init", "-q", "--object-format=sha1");
	setupGit(upstream, "config", "uploadpack.allowReachableSHA1InWant", "true");
	const base = await commit(upstream, "base\n");
	setupGit(root, "clone", "-q", "--no-local", upstream, checkout);
	const head = await commit(upstream, contents);
	await writeFile(join(checkout, "file.txt"), "staged\n");
	setupGit(checkout, "add", "--", "file.txt");
	await writeFile(join(checkout, "file.txt"), "working\n");
	const remote = { url: pathToFileURL(upstream).href, protocol: "file" } as const;
	const snapshotCheckout = async () => ({
		objects: await snapshotFiles(join(checkout, ".git", "objects")),
		refs: await snapshotFiles(join(checkout, ".git", "refs")),
		head: await readFile(join(checkout, ".git", "HEAD")),
		index: await readFile(join(checkout, ".git", "index")),
		worktree: await readFile(join(checkout, "file.txt")),
	});
	return { root, upstream, checkout, scratchRoot, base, head, remote, snapshotCheckout };
}

type FileSnapshot = { [name: string]: Buffer | FileSnapshot };

async function snapshotFiles(directory: string): Promise<FileSnapshot> {
	const snapshot: FileSnapshot = {};
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		snapshot[entry.name] = entry.isDirectory() ? await snapshotFiles(path) : await readFile(path);
	}
	return snapshot;
}

async function readAndRetire<T>(opening: Promise<RevisionLease>, read: (scope: RevisionScope) => Promise<T>) {
	const lease = await opening;
	try {
		return await lease.withScope(new AbortController().signal, read);
	} finally {
		await lease.retire();
	}
}

test("reuses exact local objects in isolation from replacement refs, staged contents and the worktree", async (t) => {
	const f = await fixture(t);
	const local = await commit(f.checkout, "local replacement\n");
	setupGit(f.checkout, "replace", f.base, local);
	await writeFile(join(f.checkout, "file.txt"), "new working contents\n");
	const before = await f.snapshotCheckout();
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		git(cwd, args, options) {
			assert.ok(!args.includes("fetch"), "a local hit never starts a transfer");
			return git(cwd, args, options);
		},
	});
	await readAndRetire(store.openRevisions({ ...f, head: local }), async (scope) => {
		assert.equal(scope.base, f.base);
		assert.equal(scope.head, local);
		assert.equal((await scope.readBlob("base", "file.txt")).toString(), "base\n");
		assert.equal((await scope.readBlob("head", "file.txt")).toString(), "local replacement\n");
		const blob = setupGit(f.checkout, "rev-parse", `${local}:file.txt`);
		assert.deepEqual(await scope.blobSizes([blob, blob]), [18, 18]);
		assert.match((await scope.listTree("head")).toString(), /\tfile\.txt\0$/);
		assert.match((await scope.diff({ format: "patch", context: 0 })).toString(), /\+local replacement\n$/);
	});
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("acquires the missing head through an exact guarded fetch with a read-only local alternate", async (t) => {
	const f = await fixture(t);
	const before = await f.snapshotCheckout();
	const fetches: (readonly string[])[] = [];
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		git(cwd, args, options) {
			if (args.includes("fetch")) {
				assert.notEqual(cwd, f.checkout);
				assert.ok(options?.maxFileBytes, "a fetch must use the write guard");
				fetches.push(args);
			}
			return git(cwd, args, options);
		},
	});
	await readAndRetire(store.openRevisions(f), async (scope) => {
		assert.equal((await scope.readBlob("head", "file.txt")).toString(), "head\n");
		assert.ok(scope.scratchBytes > 0);
	});
	assert.equal(fetches.length, 1);
	const [fetch] = fetches;
	assert.ok(fetch);
	assert.ok(fetch.includes(f.head));
	assert.ok(fetch.includes(`--negotiation-tip=${f.base}`));
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("acquires both pinned commits without a checkout object store", async (t) => {
	const f = await fixture(t);
	const store = createRevisionStore({ git, scratchRoot: f.scratchRoot });
	assert.deepEqual(
		await readAndRetire(store.openRevisions({ ...f, checkout: undefined }), async (scope) =>
			Promise.all([scope.readBlob("base", "file.txt"), scope.readBlob("head", "file.txt")]),
		),
		[Buffer.from("base\n"), Buffer.from("head\n")],
	);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("refuses unavailable IDs, rev expressions and tag IDs without substituting the current ref", async (t) => {
	const f = await fixture(t);
	setupGit(f.upstream, "tag", "-am", "annotated tag", "fixture-tag");
	const tag = setupGit(f.upstream, "rev-parse", "fixture-tag");
	const before = await f.snapshotCheckout();
	const store = createRevisionStore({ git, scratchRoot: f.scratchRoot });
	for (const head of ["f".repeat(40), "HEAD", `${f.head}^0`, tag]) {
		await assert.rejects(store.openRevisions({ ...f, head }), RevisionStoreError);
		assert.deepEqual(await readdir(f.scratchRoot), []);
	}
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("a missing required blob fails the read with a recoverable error", async (t) => {
	const f = await fixture(t);
	const head = await commit(f.checkout, "incomplete local revision\n");
	const blob = setupGit(f.checkout, "rev-parse", `${head}:file.txt`);
	await rm(join(f.checkout, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
	const before = await f.snapshotCheckout();
	const store = createRevisionStore({ git, scratchRoot: f.scratchRoot });
	await readAndRetire(store.openRevisions({ ...f, head }), async (scope) => {
		for (const read of [() => scope.readBlob("head", "file.txt"), () => scope.blobSizes([blob])]) {
			await assert.rejects(read(), { message: "A required object in the pinned Git revisions is unavailable" });
		}
	});
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("an oversized incoming pack is rejected by Git's write guard before aggregate admission", async (t) => {
	const payload = randomBytes(96 * 1024);
	const f = await fixture(t, payload);
	const before = await f.snapshotCheckout();
	const maxFileBytes = 16 * 1024;
	let cappedFetchFailed = false;
	const remoteGit: GitProcess = async (cwd, args, options) => {
		if (!args.includes("fetch")) return git(cwd, args, options);
		assert.equal(options?.maxFileBytes, maxFileBytes);
		try {
			const result = await git(cwd, args, options);
			cappedFetchFailed = result.code !== 0;
			return result;
		} catch (error) {
			cappedFetchFailed = true;
			throw error;
		}
	};
	const capped = createRevisionStore({
		git: remoteGit,
		scratchRoot: f.scratchRoot,
		maxFileBytes,
		maxScratchBytes: 128 * 1024,
	});
	await assert.rejects(capped.openRevisions(f), RevisionStoreError);
	assert.ok(cappedFetchFailed, "the native fetch failed while writing the pack");
	assert.deepEqual(await readdir(f.scratchRoot), []);
	const regular = createRevisionStore({ git, scratchRoot: f.scratchRoot });
	await readAndRetire(regular.openRevisions(f), async (scope) => {
		assert.ok(scope.scratchBytes > maxFileBytes);
		assert.deepEqual(await scope.readBlob("head", "file.txt"), payload);
	});
	assert.deepEqual(await readdir(f.scratchRoot), []);

	const aggregateCapped = createRevisionStore({ git, scratchRoot: f.scratchRoot, maxScratchBytes: maxFileBytes });
	await assert.rejects(aggregateCapped.openRevisions(f), {
		message: "Pinned Git acquisition exceeded its storage budget",
	});
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("aborting a stalled native transfer releases admission after process settlement and cleanup", {
	timeout: 10_000,
}, async (t) => {
	const f = await fixture(t);
	const before = await f.snapshotCheckout();
	const marker = join(f.root, "upload-pack-entered");
	const uploadPack = join(f.root, "upload-pack");
	await writeFile(
		uploadPack,
		`#!${process.execPath}
const { writeFileSync } = require("node:fs");
process.on("SIGTERM", () => {});
writeFileSync(process.env.FORGE_TEST_TRANSFER_MARKER, String(process.pid));
setInterval(() => {}, 1000);
`,
	);
	await chmod(uploadPack, 0o755);
	const transfer = createGitProcess({ ...gitEnvironment, FORGE_TEST_TRANSFER_MARKER: marker });
	let stall = true;
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		capacity: 1,
		git(cwd, args, options) {
			const fetchAt = args.indexOf("fetch");
			if (!stall || fetchAt < 0) return git(cwd, args, options);
			return transfer(
				cwd,
				[...args.slice(0, fetchAt + 1), `--upload-pack=${uploadPack}`, ...args.slice(fetchAt + 1)],
				options,
			);
		},
	});
	const controller = new AbortController();
	const reason = new Error("caller cancelled the acquisition");
	t.after(() => controller.abort());
	const failure = assert.rejects(store.openRevisions({ ...f, signal: controller.signal }), (error) => error === reason);
	const pid = await waitForPid(marker);
	assert.equal((await readdir(f.scratchRoot)).length, 1);
	await assert.rejects(store.openRevisions(f), RevisionStoreError);
	assert.equal((await readdir(f.scratchRoot)).length, 1);
	controller.abort(reason);
	await failure;
	// Linux can retain a dead orphan until its external subreaper collects it.
	const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (stat) assert.match(stat.slice(stat.lastIndexOf(")") + 2), /^[ZX] /);
	assert.deepEqual(await readdir(f.scratchRoot), []);

	stall = false;
	const head = await readAndRetire(store.openRevisions(f), async (scope) =>
		(await scope.readBlob("head", "file.txt")).toString(),
	);
	assert.equal(head, "head\n");
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

async function waitForPid(path: string): Promise<number> {
	for (let attempt = 0; attempt < 200; attempt++) {
		const value = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (value) return Number(value);
		await delay(10);
	}
	throw new Error("Upload-pack did not reach the transfer barrier");
}

test("a throwing borrower drains its Git reads before retirement removes scratch", { timeout: 5000 }, async (t) => {
	const f = await fixture(t);
	const before = await f.snapshotCheckout();
	const closing = Promise.withResolvers<void>();
	const settleRead = Promise.withResolvers<void>();
	t.after(() => settleRead.resolve());
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		capacity: 1,
		async git(cwd, args, options) {
			if (args.includes("ls-tree")) {
				options?.signal?.addEventListener("abort", () => closing.resolve(), { once: true });
				await settleRead.promise;
			}
			return git(cwd, args, options);
		},
	});
	const expected = new Error("borrow failed");
	const lease = await store.openRevisions(f);
	const failure = assert.rejects(
		lease.withScope(new AbortController().signal, async (scope) => {
			assert.equal((await scope.readBlob("head", "file.txt")).toString(), "head\n");
			void scope.listTree("head");
			throw expected;
		}),
		(error) => error === expected,
	);
	await Promise.race([closing.promise, failure.then(() => assert.fail("scope settled before cancelling the read"))]);
	const retired = lease.retire();
	assert.equal((await readdir(f.scratchRoot)).length, 1);
	settleRead.resolve();
	await failure;
	await retired;
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("cancelling a stalled borrower closes its scope and observes late failure", async (t) => {
	const f = await fixture(t);
	const entered = Promise.withResolvers<() => Promise<Buffer>>();
	const stalled = Promise.withResolvers<void>();
	const store = createRevisionStore({ git, scratchRoot: f.scratchRoot });
	const lease = await store.openRevisions(f);
	t.after(() => lease.retire());
	const controller = new AbortController();
	const reason = new Error("request deadline");
	const failure = assert.rejects(
		lease.withScope(controller.signal, async (scope) => {
			entered.resolve(() => scope.listTree("head"));
			await stalled.promise;
		}),
		(error) => error === reason,
	);
	const lateRead = await entered.promise;
	controller.abort(reason);
	await failure;
	await assert.rejects(lateRead(), (error) => error === reason);
	stalled.reject(new Error("late borrower failure"));
	assert.equal(lease.reusable, true);
	await lease.retire();
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("the acquisition deadline aborts a stalled transfer and releases its reservation", async (t) => {
	const f = await fixture(t);
	const timeoutMs = 1000;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const entered = Promise.withResolvers<void>();
	let stall = true;
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		capacity: 1,
		timeoutMs,
		async git(cwd, args, options) {
			if (!stall || !args.includes("fetch")) return git(cwd, args, options);
			const signal = options?.signal;
			assert.ok(signal);
			return new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				entered.resolve();
			});
		},
	});
	const failure = assert.rejects(store.openRevisions(f), { message: "Pinned Git acquisition timed out" });
	await Promise.race([entered.promise, failure.then(() => assert.fail("transfer did not start"))]);
	t.mock.timers.tick(timeoutMs);
	await failure;
	assert.deepEqual(await readdir(f.scratchRoot), []);
	stall = false;
	await (await store.openRevisions(f)).retire();
});

test("one retained acquisition serves independent scopes after its acquisition deadline", async (t) => {
	const f = await fixture(t);
	const before = await f.snapshotCheckout();
	const timeoutMs = 1000;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const acquisition = new AbortController();
	let fetches = 0;
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		timeoutMs,
		git(cwd, args, options) {
			if (args.includes("fetch")) fetches += 1;
			return git(cwd, args, options);
		},
	});

	const lease = await store.openRevisions({ ...f, signal: acquisition.signal });
	t.after(() => lease.retire());
	t.mock.timers.tick(timeoutMs);
	acquisition.abort();

	const signal = new AbortController().signal;
	const head = await lease.withScope(signal, (scope) => scope.readBlob("head", "file.txt"));
	assert.equal(head.toString(), "head\n");
	const diff = await lease.withScope(signal, (scope) => scope.diff({ format: "patch" }));
	assert.match(diff.toString(), /-base\n\+head\n$/);
	const headBlob = setupGit(f.upstream, "rev-parse", `${f.head}:file.txt`);
	const added = await lease.withScope(signal, (scope) => scope.diffBlobs({ head: headBlob }));
	assert.match(added.toString(), /@@ -0,0 \+1 @@\n\+head\n$/);
	assert.equal(fetches, 1);
	assert.equal((await readdir(f.scratchRoot)).length, 1);
	assert.equal(lease.reusable, true);
	await lease.retire();
	assert.deepEqual(await readdir(f.scratchRoot), []);
	assert.deepEqual(await f.snapshotCheckout(), before);
});

test("in-flight blob reads honor both per-call and scope cancellation without invalidating the lease", async (t) => {
	const f = await fixture(t);
	const oid = setupGit(f.upstream, "rev-parse", `${f.head}:file.txt`);
	let entered = Promise.withResolvers<AbortSignal>();
	let release = Promise.withResolvers<void>();
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		async git(cwd, args, options) {
			if (args.at(-2) !== "blob" || args.at(-1) !== oid) return git(cwd, args, options);
			const signal = options?.signal;
			assert.ok(signal);
			entered.resolve(signal);
			await release.promise;
			throw new Error("Git interrupted");
		},
	});
	const lease = await store.openRevisions(f);
	t.after(() => lease.retire());
	for (const cancel of ["read", "scope"]) {
		const outer = new AbortController();
		const read = new AbortController();
		const reason = new Error(`cancel ${cancel}`);
		const failure = assert.rejects(
			lease.withScope(outer.signal, (scope) => scope.blobContent(oid, undefined, read.signal)),
			(error) => error === reason,
		);
		const runnerSignal = await entered.promise;
		(cancel === "read" ? read : outer).abort(reason);
		release.resolve();
		await failure;
		assert.equal(runnerSignal.reason, reason);
		assert.equal(lease.reusable, true);
		entered = Promise.withResolvers<AbortSignal>();
		release = Promise.withResolvers<void>();
	}
});

test("retirement waits for a cancelled borrow to drain and keeps its disk reservation", {
	timeout: 5000,
}, async (t) => {
	const f = await fixture(t);
	const entered = Promise.withResolvers<void>();
	const cancelled = Promise.withResolvers<void>();
	const drained = Promise.withResolvers<void>();
	t.after(() => drained.resolve());
	const maxFileBytes = 64 * 1024;
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		maxFileBytes,
		maxTotalScratchBytes: 3 * maxFileBytes + 1024 * 1024,
		async git(cwd, args, options) {
			const result = await git(cwd, args, options);
			if (args.includes("ls-tree")) {
				options?.signal?.addEventListener("abort", () => cancelled.resolve(), { once: true });
				entered.resolve();
				await drained.promise;
			}
			return result;
		},
	});
	const lease = await store.openRevisions(f);
	const first = new AbortController();
	const other = new AbortController();
	const reason = new Error("cancel only the first borrow");
	const failure = assert.rejects(
		lease.withScope(first.signal, (scope) => scope.listTree("head")),
		{
			message: reason.message,
		},
	);
	await entered.promise;
	first.abort(reason);
	await cancelled.promise;
	const head = await lease.withScope(other.signal, (scope) => scope.readBlob("head", "file.txt"));
	assert.equal(head.toString(), "head\n");
	assert.equal(lease.reusable, true);

	const retirement = lease.retire();
	assert.equal(lease.retire(), retirement);
	assert.equal(lease.reusable, false);
	await assert.rejects(
		lease.withScope(other.signal, async () => assert.fail("admission after retirement")),
		{
			message: "The pinned Git revisions have been retired",
		},
	);
	await assert.rejects(store.openRevisions(f), { message: "Pinned Git storage capacity is exhausted" });
	assert.equal((await readdir(f.scratchRoot)).length, 1);

	drained.resolve();
	await failure;
	await retirement;
	assert.deepEqual(await readdir(f.scratchRoot), []);
	const replacement = await store.openRevisions(f);
	await replacement.retire();
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("failed retirement keeps its accepted disk reservation", async (t) => {
	const f = await fixture(t);
	const maxFileBytes = 64 * 1024;
	let removals = 0;
	const store = createRevisionStore({
		git,
		scratchRoot: f.scratchRoot,
		maxFileBytes,
		maxTotalScratchBytes: 3 * maxFileBytes + 1024 * 1024,
		async removeDirectory(path) {
			removals += 1;
			throw new Error(`No removal of ${path}`);
		},
	});
	const lease = await store.openRevisions(f);
	await assert.rejects(lease.retire(), { message: "Pinned Git scratch cleanup failed" });
	await assert.rejects(lease.retire(), RevisionStoreError);
	assert.equal(removals, 1);
	await assert.rejects(store.openRevisions(f), { message: "Pinned Git storage capacity is exhausted" });
	assert.equal((await readdir(f.scratchRoot)).length, 1);
});

test("output limits and malformed statistics preserve lease reuse while missing objects prevent it", async (t) => {
	const f = await fixture(t);
	const head = await commit(f.checkout, "local head\n");
	const blob = setupGit(f.checkout, "rev-parse", `${head}:file.txt`);
	const path = join(f.checkout, ".git", "objects", blob.slice(0, 2), blob.slice(2));
	const original = await readFile(path);
	const store = createRevisionStore({
		scratchRoot: f.scratchRoot,
		async git(cwd, args, options) {
			if (args.includes("--numstat")) {
				return { code: 0, stdout: Buffer.from(`-\t1\t\0${blob}\0${blob}\0`), stderr: Buffer.alloc(0) };
			}
			return git(cwd, args, options);
		},
	});
	const signal = new AbortController().signal;
	const lease = await store.openRevisions({ ...f, head });
	t.after(() => lease.retire());
	await assert.rejects(
		lease.withScope(signal, (scope) => scope.readBlob("head", "file.txt", 1)),
		GitOutputLimitError,
	);
	assert.equal(lease.reusable, true);
	await assert.rejects(
		lease.withScope(signal, (scope) => scope.blobStatistics({ head: blob })),
		RevisionStoreError,
	);
	assert.equal(lease.reusable, true);
	await rm(path);
	await assert.rejects(
		lease.withScope(signal, (scope) => scope.blobSizes([blob])),
		{
			message: "A required object in the pinned Git revisions is unavailable",
		},
	);
	assert.equal(lease.reusable, false);
	await writeFile(path, original);
	const replacement = await store.openRevisions({ ...f, head });
	t.after(() => replacement.retire());
	assert.equal(replacement.reusable, true);
	assert.deepEqual(await replacement.withScope(signal, (scope) => scope.blobSizes([blob])), [11]);
});
