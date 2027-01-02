import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
	createGitProcess,
	createRevisionStore,
	FILE_PATCH_LIMIT,
	GitOutputLimitError,
	type GitProcess,
} from "../../../../../../lib/git/index.ts";
import { resolveRepositories } from "../../../../../workspace-repositories/index.ts";
import type { ScopedMaterializedComparison } from "../../../comparison-source.ts";
import { createGitLabMrAcquisition, createGitLabMrComparisonFactory, GitLabMrError } from "../index.ts";

const origin = "https://gitlab.example.test";
const signal = () => new AbortController().signal;

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-mr-comparison-"));
	t.after(() => rm(root, { force: true, recursive: true }));
	const checkout = join(root, "checkout");
	const workspaceRoot = join(checkout, "scope");
	const scratchRoot = join(root, "scratch");
	await Promise.all([mkdir(workspaceRoot, { recursive: true }), mkdir(scratchRoot)]);
	const git = createGitProcess({
		PATH: "/usr/bin:/bin",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
	});
	async function run(...args: string[]) {
		const result = await git(checkout, args);
		assert.equal(result.code, 0, result.stderr.toString());
		return result.stdout.toString().trim();
	}
	await run("init", "--quiet", "--object-format=sha1");
	await run("config", "user.name", "Forge");
	await run("config", "user.email", "forge@example.test");
	await run("remote", "add", "origin", `${origin}/team/project.git`);
	async function put(path: string, value: string | Buffer) {
		const target = join(checkout, path);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, value);
	}
	async function commit(label: string) {
		await run("add", "-A");
		await run("commit", "-qm", label);
		return run("rev-parse", "HEAD");
	}
	async function start(base: string, head: string, commands = git) {
		// Inert .git scratch metadata must not change the main participant's Git authority.
		await mkdir(join(workspaceRoot, ".git", "objects"), { recursive: true });
		await mkdir(join(workspaceRoot, "child"), { recursive: true });
		await run("-C", "scope/child", "init", "-q");
		const repositories = await resolveRepositories(workspaceRoot, [{ path: "." }, { path: "child" }], git);
		const acquisition = createGitLabMrAcquisition({
			origin,
			token: "test",
			git: commands,
			workspaceRoot,
			repositories,
			revisionStore: createRevisionStore({ git: commands, scratchRoot }),
			fetch: async () => Response.json([{ id: 17, base_commit_sha: base, head_commit_sha: head }]),
		});
		const factory = createGitLabMrComparisonFactory({
			acquisition,
			workspaceRoot,
			repositories,
			codebases: [{ id: "review", root: workspaceRoot, guide: join(workspaceRoot, "Guide.md"), parents: [] }],
		});
		return factory({ repositoryPath: ".", iid: 42 });
	}
	return { checkout, git, scratchRoot, put, commit, run, start };
}

test("clips crossing renames and keeps exact names, side kinds, and pinned byte observations", async (t) => {
	const f = await fixture(t);
	const unusual = ':(literal):"name" 😀\n\t.txt';
	const incoming = "incoming rename\n";
	const outgoing = "outgoing rename\n";
	const kept = "kept rename\n";
	await f.put("outside.txt", incoming);
	await f.put("scope/outgoing.txt", outgoing);
	await f.put("scope/child/from-child.txt", kept);
	await f.put(`scope/${unusual}`, "old\n");
	await f.put("scope/transition.md", "old target\n");
	await f.put("scope/dir.md", "previous file\n");
	await f.put("scope/gitlink", "regular file before gitlink\n");
	await f.put("scope/stray/hidden.txt", "before\n");
	await f.run("add", "-A");
	// A gitlink records an object ID without requiring that object in this repository.
	await f.run("update-index", "--add", "--cacheinfo", ["160000", "1".repeat(40), "scope/from-gitlink"].join(","));
	await f.run("commit", "-qm", "base");
	const base = await f.run("rev-parse", "HEAD");
	await f.run("mv", "outside.txt", "scope/incoming.txt");
	await f.run("mv", "scope/outgoing.txt", "outside-outgoing.txt");
	await f.run("mv", "scope/child/from-child.txt", "scope/inside.txt");
	await f.put(`scope/${unusual}`, "pinned head\n");
	await rm(join(f.checkout, "scope", "transition.md"));
	await symlink("new target", join(f.checkout, "scope", "transition.md"));
	await rm(join(f.checkout, "scope", "dir.md"));
	await f.put("scope/dir.md/child.txt", "child\n");
	await f.run("rm", "scope/gitlink", "scope/from-gitlink");
	await f.put("scope/from-gitlink", "regular file after gitlink\n");
	await f.put("scope/stray/hidden.txt", "after\n");
	await f.run("add", "-A");
	await f.run("update-index", "--add", "--cacheinfo", `160000,${base},scope/gitlink`);
	await f.run("commit", "-qm", "head");
	const head = await f.run("rev-parse", "HEAD");
	await f.put(`scope/${unusual}`, "different working file bytes\n");
	await f.run("-C", "scope/stray", "init", "-q");
	const source = await f.start(base, head);
	const discovery = await source.discover(signal());
	t.after(() => discovery.retire?.());
	assert.equal(await source.discover(signal(), discovery), discovery);
	assert.equal((await readdir(f.scratchRoot)).length, 1);
	const materialized = await discovery.materialize({ signal: signal(), markdownBytes: true });
	const { tree, comparison } = materialized;
	assert.deepEqual(comparison, { kind: "gitlab-mr", repository: ".", iid: 42, versionId: 17, base, head });
	assert.deepEqual(
		tree.entries.map(({ path, kind }) => [path, kind]),
		[
			[unusual, "modified"],
			["dir.md", "deleted"],
			["dir.md/child.txt", "added"],
			["from-gitlink", "added"],
			["gitlink", "deleted"],
			["incoming.txt", "added"],
			["inside.txt", "added"],
			["outgoing.txt", "deleted"],
			["transition.md", "modified"],
		],
	);
	const historical = tree.nodes.get(unusual);
	assert.ok(historical);
	assert.equal(await materialized.currentByteSize(historical, signal()), Buffer.byteLength("pinned head\n"));
	assert.equal(historical.current?.codebase?.id, "review");
	assert.equal(tree.nodes.get("dir.md")?.current?.kind, "directory");
	assert.equal(tree.nodes.get("dir.md")?.markdownBytes, undefined);
	assert.deepEqual(tree.nodes.get("transition.md")?.markdownBytes, {
		base: Buffer.byteLength("old target\n"),
		current: Buffer.byteLength("new target"),
	});

	const inspect = (path: string, context: 3 | "all" = 3) => discovery.fileDiff({ path, context, signal: signal() });
	const patch = await inspect(unusual);
	assert.equal(patch.kind, "text");
	assert.match(patch.patch, /\+pinned head\n/);
	assert.ok(patch.patch.includes(':(literal):\\"name\\"'));
	assert.ok(patch.patch.includes("\\n\\t.txt"));
	assert.equal(patch.current.path, unusual);
	assert.deepEqual(patch.comparison, comparison);
	for (const [path, expected, stats] of [
		["incoming.txt", /\+incoming rename/, { added: 1, removed: 0, binary: false }],
		["inside.txt", /\+kept rename/, { added: 1, removed: 0, binary: false }],
		["outgoing.txt", /-outgoing rename/, { added: 0, removed: 1, binary: false }],
	] as const) {
		const short = await inspect(path);
		const full = await inspect(path, "all");
		assert.equal(short.kind, "text");
		assert.equal(full.kind, "text");
		assert.equal(short.patch, full.patch);
		assert.match(short.patch, expected);
		assert.doesNotMatch(short.patch, /rename (from|to)/);
		assert.deepEqual(short.statistics, stats);
	}
	const link = await inspect("transition.md");
	assert.equal(link.kind, "text");
	assert.equal(link.base.kind, "file");
	assert.equal(link.current.kind, "symlink");
	assert.match(link.patch, /old mode 100644\nnew mode 120000\n/);
	assert.match(link.patch, /@@ -1 \+1 @@\n-old target\n\+new target\n\\ No newline/);
	assert.deepEqual(link.statistics, tree.nodes.get("transition.md")?.statistics);
	const directory = await inspect("dir.md");
	assert.equal(directory.kind, "text");
	assert.deepEqual(directory.current, {
		path: "dir.md",
		kind: "directory",
		mode: "040000",
		present: true,
		codebase: historical.current?.codebase,
	});
	assert.doesNotMatch(directory.patch, /dir\.md\/child\.txt/);
	const gitlink = await inspect("gitlink");
	assert.equal(gitlink.kind, "text");
	assert.equal(gitlink.current.present, false);
	assert.doesNotMatch(gitlink.patch, /Subproject commit/);
	const fromGitlink = await inspect("from-gitlink");
	assert.equal(fromGitlink.kind, "text");
	assert.equal(fromGitlink.base.present, false);
	assert.doesNotMatch(fromGitlink.patch, /Subproject commit/);
	assert.deepEqual(await inspect("stray/hidden.txt"), { kind: "not_changed", comparison: comparison });
	assert.deepEqual(await inspect("child/from-child.txt"), { kind: "not_changed", comparison: comparison });
	await discovery.retire?.();
	assert.deepEqual(await readdir(f.scratchRoot), []);
	await assert.rejects(inspect("child/from-child.txt"), GitLabMrError);
});

test("uses one CR-at-EOL rule for counts and patches, preserving whitespace, binary, and encoding", async (t) => {
	const f = await fixture(t);
	await f.put("scope/eol.md", "one\r\nlast\r\n");
	await f.put("scope/edited.md", "unchanged\r\nline  \r\nlast\r\n");
	await f.put("scope/type.md", "new target\r\n");
	await f.put("scope/run.sh", "#!/bin/sh\n");
	const large = `${"x".repeat(4095)}\n`.repeat(1150);
	await f.put("scope/large.txt", `A\n${large}`);
	const renamedLines = Array.from({ length: 40 }, (_, line) => `line ${line}\n`).join("");
	await f.put("scope/before.txt", renamedLines);
	const base = await f.commit("base");
	await f.run("mv", "scope/before.txt", "scope/after.md");
	await f.put("scope/after.md", renamedLines.replace("line 20\n", "line 20++\n"));
	await f.put("scope/eol.md", "one\nlast\n");
	await f.put("scope/edited.md", "unchanged\nline \nlast\n");
	await rm(join(f.checkout, "scope", "type.md"));
	await symlink("new target\n", join(f.checkout, "scope", "type.md"));
	await f.put("scope/binary.md", Buffer.from([0, 10]));
	await f.put("scope/encoding.md", Buffer.from([255, 10]));
	await f.put("scope/large.txt", `B\n${large}`);
	await f.run("add", "-A");
	await f.run("update-index", "--chmod=+x", "scope/run.sh");
	await f.run("commit", "-qm", "head");
	const head = await f.run("rev-parse", "HEAD");
	await f.put("scope/.gitattributes", "edited.md -diff\n");
	const source = await f.start(base, head);
	const discovery = await source.discover(signal());
	t.after(() => discovery.retire?.());
	const result = await discovery.materialize({ signal: signal(), markdownBytes: true });
	const inspect = (path: string, context: 3 | "all" = 3) => discovery.fileDiff({ path, context, signal: signal() });
	for (const path of ["eol.md", "type.md", "run.sh"]) {
		const file = await inspect(path);
		assert.equal(file.kind, "metadata_only", path);
		assert.deepEqual(file.statistics, { added: 0, removed: 0, binary: false });
		assert.deepEqual(file.statistics, result.tree.nodes.get(path)?.statistics);
		if (path === "run.sh") {
			assert.equal(result.tree.nodes.get(path)?.markdownBytes, undefined);
			assert.equal(file.base.mode, "100644");
			assert.equal(file.current.mode, "100755");
		} else {
			assert.ok(result.tree.nodes.get(path)?.markdownBytes);
		}
	}
	const edited = await inspect("edited.md", "all");
	assert.equal(edited.kind, "text");
	assert.match(edited.patch, /-line {2}\r\n\+line \n/);
	assert.doesNotMatch(edited.patch, /^[-+]unchanged/m);
	assert.deepEqual(edited.statistics, { added: 1, removed: 1, binary: false });
	assert.deepEqual(edited.statistics, result.tree.nodes.get("edited.md")?.statistics);
	assert.deepEqual(result.tree.nodes.get("edited.md")?.markdownBytes, {
		base: Buffer.byteLength("unchanged\r\nline  \r\nlast\r\n"),
		current: Buffer.byteLength("unchanged\nline \nlast\n"),
	});
	for (const reason of ["binary", "encoding"] as const) {
		const file = await inspect(`${reason}.md`);
		assert.equal(file.kind, "unsupported");
		assert.equal(file.reason, reason);
		const content = await discovery.fileContent({ path: `${reason}.md`, signal: signal() });
		assert.equal(content.kind, "unsupported");
		assert.equal(content.reason, reason);
	}
	assert.equal(result.tree.nodes.get("binary.md")?.markdownBytes, null);
	const shortRename = await inspect("after.md");
	const fullRename = await inspect("after.md", "all");
	assert.equal(shortRename.kind, "text");
	assert.equal(fullRename.kind, "text");
	assert.deepEqual(shortRename.baseline, { kind: "commit", oid: base });
	assert.equal(shortRename.changeKind, "renamed");
	assert.equal(shortRename.from, "before.txt");
	assert.match(shortRename.patch, /rename from before\.txt\nrename to after\.md\n/);
	assert.match(shortRename.patch, /@@ -18,7 \+18,7 @@/);
	assert.match(fullRename.patch, /@@ -1,40 \+1,40 @@/);
	assert.deepEqual(shortRename.statistics, { added: 1, removed: 1, binary: false });
	assert.deepEqual(fullRename.statistics, shortRename.statistics);
	assert.deepEqual(result.tree.nodes.get("after.md")?.statistics, shortRename.statistics);
	assert.deepEqual(result.tree.nodes.get("after.md")?.markdownBytes, {
		base: Buffer.byteLength(renamedLines),
		current: Buffer.byteLength(renamedLines.replace("line 20\n", "line 20++\n")),
	});
	const renameContent = await discovery.fileContent({ path: "after.md", signal: signal() });
	assert.equal(renameContent.kind, "text");
	assert.equal(renameContent.side, "current");
	assert.equal(renameContent.content, renamedLines.replace("line 20\n", "line 20++\n"));
	const eolContent = await discovery.fileContent({ path: "eol.md", signal: signal() });
	assert.equal(eolContent.kind, "text");
	assert.equal(eolContent.side, "current");
	assert.equal(eolContent.content, "one\nlast\n");

	const short = await inspect("large.txt");
	assert.equal(short.kind, "text");
	const full = await inspect("large.txt", "all");
	assert.equal(full.kind, "unsupported");
	assert.equal(full.reason, "too_large");
	assert.equal(full.limitBytes, FILE_PATCH_LIMIT);
	assert.deepEqual(full.statistics, short.statistics);
});

test("keeps the pin reusable after bounded reads and drains a scoped borrower before retirement", async (t) => {
	const f = await fixture(t);
	await f.put("scope/file.txt", "old\n");
	const base = await f.commit("base");
	await f.put("scope/file.txt", "head\n");
	const head = await f.commit("head");
	const call = new AbortController();
	const git: GitProcess = (directory, args, options) => {
		if (args.includes("cat-file") && args.includes("blob")) {
			if (options?.maxStdoutBytes === 10) call.abort(new Error("cancel one blob"));
			if (options?.maxStdoutBytes === 11) throw new GitOutputLimitError("fixture limit");
		}
		return f.git(directory, args, options);
	};
	const source = await f.start(base, head, git);
	const discovery = await source.discover(signal());
	t.after(() => discovery.retire?.());
	let retired = false;
	let retirement: Promise<void> | undefined;
	await discovery.withMaterialized({ signal: signal() }, async ({ tree, byteSize, readText }) => {
		const node = tree.nodes.get("file.txt");
		assert.ok(node);
		assert.deepEqual(await byteSize(node, "base", signal()), { kind: "bytes", bytes: 4 });
		await assert.rejects(
			readText(node, "base", { signal: call.signal, maxBytes: 10 }),
			(error) => error === call.signal.reason,
		);
		assert.deepEqual(await readText(node, "current", { signal: signal(), maxBytes: 11 }), {
			kind: "unavailable",
			reason: "too_large",
			limitBytes: 11,
		});
		assert.equal(await source.discover(signal(), discovery), discovery);
		assert.ok(discovery.retire);
		retirement = discovery.retire().then(() => {
			retired = true;
		});
		await assert.rejects(discovery.materialize({ signal: signal() }), GitLabMrError);
		assert.deepEqual(await readText(node, "current", { signal: signal() }), {
			kind: "text",
			content: "head\n",
			bytes: 5,
		});
		assert.equal((await readdir(f.scratchRoot)).length, 1);
		assert.equal(retired, false);
	});
	await retirement;
	assert.equal(retired, true);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("closes a cancelled scope and reopens the unchanged pin after a lazy local blob disappears", async (t) => {
	const f = await fixture(t);
	await f.put("scope/file.txt", "base\n");
	const base = await f.commit("base");
	await f.put("scope/file.txt", "head\n");
	const head = await f.commit("head");
	const remote = join(dirname(f.checkout), "remote");
	await f.run("clone", "--bare", "--no-local", f.checkout, remote);
	await f.run("--git-dir", remote, "update-ref", "refs/heads/review-base", base);
	let fetches = 0;
	const git: GitProcess = (directory, args, options) => {
		if (!args.includes("fetch")) return f.git(directory, args, options);
		fetches++;
		assert.deepEqual(args.slice(-3), [`${origin}/team/project.git`, base, head]);
		return f.git(
			directory,
			args.map((arg) => {
				if (arg === `${origin}/team/project.git`) return pathToFileURL(remote).href;
				return arg.replace(/^protocol\.https\.allow=/, "protocol.file.allow=");
			}),
			options,
		);
	};
	const source = await f.start(base, head, git);
	const previous = await source.discover(signal());
	t.after(() => previous.retire?.());
	assert.equal(fetches, 0);
	const oid = await f.run("rev-parse", "HEAD:scope/file.txt");
	const object = join(f.checkout, ".git", "objects", oid.slice(0, 2), oid.slice(2));
	const outer = new AbortController();
	const release = Promise.withResolvers<void>();
	t.after(() => release.resolve());
	let scoped: ScopedMaterializedComparison | undefined;
	const run = previous.withMaterialized({ signal: outer.signal }, async (scope) => {
		scoped = scope;
		outer.abort(new Error("stop analysis"));
		await release.promise;
	});
	await assert.rejects(run, (error) => error === outer.signal.reason);
	assert.ok(scoped);
	const node = scoped.tree.nodes.get("file.txt");
	assert.ok(node);
	await assert.rejects(scoped.currentByteSize(node, signal()), GitLabMrError);
	await assert.rejects(scoped.byteSize(node, "base", signal()), GitLabMrError);
	await assert.rejects(scoped.readText(node, "base", { signal: signal() }), GitLabMrError);
	release.resolve();
	assert.equal(await source.discover(signal(), previous), previous);
	await previous.withMaterialized({ signal: signal() }, async (scope) => {
		const file = scope.tree.nodes.get("file.txt");
		assert.ok(file);
		await rm(object);
		await assert.rejects(scope.readText(file, "current", { signal: signal() }), GitLabMrError);
	});
	const refreshed = await source.discover(signal(), previous);
	t.after(() => refreshed.retire?.());
	assert.notEqual(refreshed, previous);
	await assert.rejects(previous.fileDiff({ path: "file.txt", signal: signal(), context: 3 }), GitLabMrError);
	const file = await refreshed.fileDiff({ path: "file.txt", signal: signal(), context: 3 });
	assert.deepEqual(file.comparison, { kind: "gitlab-mr", repository: ".", iid: 42, versionId: 17, base, head });
	assert.equal(file.kind, "text");
	assert.match(file.patch, /\+head/);
	assert.equal(fetches, 1);
	await assert.rejects(lstat(object), { code: "ENOENT" });
});

test("selected-file statistics only read the requested pair and required output limits keep the lease reusable", async (t) => {
	const f = await fixture(t);
	await f.put("scope/selected.txt", "base\n");
	await f.put("scope/unrelated.txt", "base\n");
	const base = await f.commit("base");
	await f.put("scope/selected.txt", "selected head\n");
	await f.put("scope/unrelated.txt", "unrelated head\n");
	const head = await f.commit("head");
	const git: GitProcess = (cwd, args, options) => {
		if (args.includes("--numstat") && args.includes("scope/unrelated.txt")) {
			throw new GitOutputLimitError("fixture-only details");
		}
		return f.git(cwd, args, options);
	};
	const source = await f.start(base, head, git);
	const discovery = await source.discover(signal());
	t.after(() => discovery.retire?.());
	const file = await discovery.fileDiff({ path: "selected.txt", signal: signal(), context: 3 });
	assert.equal(file.kind, "text");
	assert.match(file.patch, /\+selected head/);
	await assert.rejects(
		discovery.materialize({ signal: signal() }),
		(error) => error instanceof GitLabMrError && error.message === "The pinned Git output exceeded its size limit",
	);
	assert.equal(await source.discover(signal(), discovery), discovery);
});
