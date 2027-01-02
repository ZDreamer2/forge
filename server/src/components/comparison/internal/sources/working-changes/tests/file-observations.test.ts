import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createGitProcess, type GitProcess } from "../../../../../../lib/git/index.ts";
import { createWorkingComparison } from "../index.ts";

const env = {
	PATH: "/usr/bin:/bin",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "Forge",
	GIT_AUTHOR_EMAIL: "forge@example.test",
	GIT_COMMITTER_NAME: "Forge",
	GIT_COMMITTER_EMAIL: "forge@example.test",
};
const signal = new AbortController().signal;

async function fixture(t: TestContext, process: GitProcess = createGitProcess(env)) {
	const gitRoot = await mkdtemp(join(tmpdir(), "forge-observations-"));
	t.after(() => rm(gitRoot, { recursive: true, force: true }));
	const root = join(gitRoot, "workspace");
	await mkdir(root);
	const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env });
	git("init", "-q", gitRoot);
	const source = createWorkingComparison({
		root,
		repositories: [{ path: ".", status: "available", gitRoot }],
		codebases: [],
		git: process,
	});
	return { root, git, source, index: join(gitRoot, ".git", "index") };
}

test("working observations read bounded regular files on each side without changing the index", async (t) => {
	const { root, git, source, index } = await fixture(t);
	await writeFile(join(root, "before"), "renamed");
	await writeFile(join(root, "note"), "€");
	await writeFile(join(root, "deleted"), "gone");
	for (const name of ["link", "folder"]) await writeFile(join(root, name), "file");
	git("add", ".");
	git("commit", "-qm", "base");
	git("mv", "before", "after");
	for (const name of ["deleted", "link", "folder"]) await rm(join(root, name));
	await symlink("note", join(root, "link"));
	await mkdir(join(root, "folder"));
	await writeFile(join(root, "folder/child"), "added");
	await writeFile(join(root, "note"), "😀");
	await writeFile(join(root, "binary"), "\0x");
	await writeFile(join(root, "late-nul"), `${"a".repeat(9000)}\0`);
	await writeFile(join(root, "invalid"), Buffer.from([0xff]));
	const original = await readFile(index);
	const discovery = await source.discover(signal);
	const scoped = await discovery.withMaterialized({ signal }, async (comparison) => {
		const node = (path: string) => {
			const entry = comparison.tree.nodes.get(path);
			assert.ok(entry, path);
			return entry;
		};
		const read = (path: string, side: "base" | "current", maxBytes?: number) =>
			comparison.readText(node(path), side, { signal, maxBytes });
		for (const side of ["base", "current"] as const) {
			const content = side === "base" ? "€" : "😀";
			const bytes = Buffer.byteLength(content);
			assert.deepEqual(await comparison.byteSize(node("note"), side, signal), { kind: "bytes", bytes });
			assert.deepEqual(await read("note", side, bytes), { kind: "text", content, bytes });
			assert.deepEqual(await read("note", side, 2), { kind: "unavailable", reason: "too_large", limitBytes: 2 });
		}
		assert.deepEqual(await read("after", "base"), { kind: "text", content: "renamed", bytes: 7 });
		assert.deepEqual(await read("deleted", "base"), { kind: "text", content: "gone", bytes: 4 });
		assert.deepEqual(await read("deleted", "current"), { kind: "unavailable", reason: "absent" });
		for (const path of ["link", "folder"]) {
			assert.deepEqual(await read(path, "base"), { kind: "text", content: "file", bytes: 4 });
			assert.deepEqual(await read(path, "current"), { kind: "unavailable", reason: "non_file" });
		}
		assert.deepEqual(await comparison.byteSize(node("binary"), "current", signal), { kind: "bytes", bytes: 2 });
		assert.equal(node("late-nul").statistics?.binary, false);
		assert.deepEqual(await read("late-nul", "current"), { kind: "unavailable", reason: "binary", bytes: 9001 });
		assert.deepEqual(await read("invalid", "current"), { kind: "unavailable", reason: "encoding", bytes: 1 });
		return comparison;
	});
	const note = scoped.tree.nodes.get("note");
	assert.ok(note);
	await assert.rejects(scoped.currentByteSize(note, signal));
	await assert.rejects(scoped.byteSize(note, "base", signal));
	await assert.rejects(scoped.readText(note, "current", { signal }));
	await discovery.withMaterialized({ signal }, async (comparison) => {
		const fresh = comparison.tree.nodes.get("note");
		assert.ok(fresh);
		assert.equal(await comparison.currentByteSize(fresh, signal), 4);
		await rm(join(root, "note"));
		await symlink("after", join(root, "note"));
		await assert.rejects(comparison.readText(fresh, "current", { signal }), /changed kind/);
	});
	assert.deepEqual(await readFile(index), original);
});

test("base preflight belongs to the session, not a waiter, and never replaces identity checks", async (t) => {
	const process = createGitProcess(env);
	let preflights = 0;
	let observing = false;
	let started = Promise.withResolvers<AbortSignal>();
	const release = Promise.withResolvers<void>();
	const siblingIdentity = Promise.withResolvers<void>();
	let drained = false;
	const { root, git, source } = await fixture(t, async (cwd, args, options) => {
		if (observing && args[0] === "config") {
			preflights++;
			const probe = options?.signal;
			assert.ok(probe);
			started.resolve(probe);
			if (preflights === 1) await release.promise;
			else {
				assert.equal(preflights, 2);
				await new Promise<void>((resolve) => probe.addEventListener("abort", () => resolve(), { once: true }));
				await setImmediate();
				drained = true;
				probe.throwIfAborted();
			}
		}
		const result = await process(cwd, args, options);
		if (observing && preflights === 1 && args.includes("--show-toplevel")) siblingIdentity.resolve();
		return result;
	});
	await writeFile(join(root, "note"), "old");
	const unborn = await source.discover(signal);
	await unborn.withMaterialized({ signal }, async (comparison) => {
		observing = true;
		const node = comparison.tree.nodes.get("note");
		assert.ok(node);
		assert.deepEqual(await comparison.byteSize(node, "base", signal), { kind: "unavailable", reason: "absent" });
		assert.deepEqual(await comparison.readText(node, "current", { signal }), {
			kind: "text",
			content: "old",
			bytes: 3,
		});
		assert.equal(preflights, 0);
		observing = false;
	});
	git("add", ".");
	git("commit", "-qm", "base");
	await writeFile(join(root, "note"), "changed");
	const discovery = await source.discover(signal);
	await discovery.withMaterialized({ signal }, async (comparison) => {
		observing = true;
		const node = comparison.tree.nodes.get("note");
		assert.ok(node);
		assert.deepEqual(await comparison.byteSize(node, "current", signal), { kind: "bytes", bytes: 7 });
		assert.equal(preflights, 0);
		const caller = new AbortController();
		const first = comparison.byteSize(node, "base", caller.signal);
		const probe = await started.promise;
		const sibling = comparison.readText(node, "base", { signal });
		await siblingIdentity.promise;
		await setImmediate();
		caller.abort(new Error("cancel waiter"));
		await assert.rejects(first, /cancel waiter/);
		assert.equal(probe.aborted, false);
		release.resolve();
		assert.deepEqual(await sibling, { kind: "text", content: "old", bytes: 3 });
		assert.deepEqual(await comparison.byteSize(node, "base", signal), { kind: "bytes", bytes: 3 });
		assert.equal(preflights, 1);
		git("init", "-q");
		await assert.rejects(comparison.readText(node, "base", { signal }), /Git root changed/);
		await rm(join(root, ".git"), { recursive: true });
		observing = false;
	});
	started = Promise.withResolvers<AbortSignal>();
	await discovery.withMaterialized({ signal }, async (comparison) => {
		observing = true;
		const node = comparison.tree.nodes.get("note");
		assert.ok(node);
		const caller = new AbortController();
		const only = comparison.readText(node, "base", { signal: caller.signal });
		const probe = await started.promise;
		caller.abort(new Error("cancel sole waiter"));
		await assert.rejects(only, /cancel sole waiter/);
		assert.equal(probe.aborted, false);
	});
	assert.equal(preflights, 2);
	assert.equal(drained, true);
});
