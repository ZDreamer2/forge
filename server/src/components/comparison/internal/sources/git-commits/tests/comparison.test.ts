import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { type TestContext, test } from "node:test";
import { createGitProcess, createLocalRevisions, type GitProcess } from "../../../../../../lib/git/index.ts";
import { resolveRepositories } from "../../../../../workspace-repositories/index.ts";
import type { ScopedMaterializedComparison } from "../../../comparison-source.ts";
import { type GitCommitsSelection, isGitRevision } from "../../../selection.ts";
import { LocalGitComparisonError } from "../../../source-errors.ts";
import { createGitCommitsComparisonFactory } from "../index.ts";

const signal = () => new AbortController().signal;

async function fixture(t: TestContext, format = "sha1") {
	const root = await mkdtemp(join(tmpdir(), "forge-git-commits-"));
	t.after(() => rm(root, { force: true, recursive: true }));
	const checkout = join(root, "checkout");
	const workspaceRoot = join(checkout, "scope");
	const scratchRoot = join(root, "scratch");
	const attributes = join(root, "attributes");
	const config = join(root, "config");
	await Promise.all([mkdir(workspaceRoot, { recursive: true }), mkdir(scratchRoot)]);
	await writeFile(config, `[core]\n\tattributesFile = ${attributes}\n`);
	const git = createGitProcess({ PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" });
	async function run(...args: string[]) {
		const result = await git(checkout, args);
		assert.equal(result.code, 0, result.stderr.toString());
		return result.stdout.toString().trim();
	}
	await run("init", "--quiet", "--initial-branch=main", `--object-format=${format}`);
	await run("config", "user.name", "Forge");
	await run("config", "user.email", "forge@example.test");
	await run("config", "core.autocrlf", "false");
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
	async function source(
		selection: GitCommitsSelection,
		commands = git,
		declarations: readonly { path: string }[] = [{ path: "." }],
	) {
		const repositories = await resolveRepositories(workspaceRoot, declarations, git);
		const repository = repositories.find(({ path }) => path === selection.repository);
		assert.equal(repository?.status, "available");
		const guarded: GitProcess = (directory, args, options) => {
			assert.ok(!args.includes("fetch"));
			assert.ok(!args.includes("hash-object") || !args.includes("-w"));
			return commands(directory, args, options);
		};
		const factory = createGitCommitsComparisonFactory({
			git: guarded,
			localRevisions: createLocalRevisions({ git: guarded, scratchRoot }),
			workspaceRoot,
			repositories,
			codebases: [{ id: "review", root: workspaceRoot, guide: join(workspaceRoot, "Guide.md"), parents: [] }],
		});
		return factory({ repository, selection });
	}
	return { attributes, checkout, workspaceRoot, git, scratchRoot, put, commit, run, source };
}

function single(commit: string): GitCommitsSelection {
	return { kind: "git-commits", repository: ".", mode: "single", commit };
}

function range(base: string, head: string): GitCommitsSelection {
	return { kind: "git-commits", repository: ".", mode: "range", base, head };
}

async function snapshotFiles(root: string) {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	const contents = new Map<string, Buffer>();
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		contents.set(relative(root, path), await readFile(path));
	}
	return contents;
}

test("bounds one revision while allowing Git's commit message, reflog, and peeling expressions", () => {
	for (const value of [
		"v2^{commit}",
		"origin/master~5",
		"HEAD^",
		"HEAD@{yesterday}",
		":/a message: match ..",
		"HEAD^{/a:b}",
	]) {
		assert.equal(isGitRevision(value), true, value);
	}
	for (const value of [
		"",
		" ",
		"--all",
		"HEAD\0",
		"HEAD\r",
		"HEAD\n",
		"HEAD:path",
		":path",
		":1:path",
		"HEAD..main",
		"HEAD...main",
		"^HEAD",
		"HEAD^!",
		"HEAD^@",
		"HEAD^-2",
		"a".repeat(1025),
	]) {
		assert.equal(isGitRevision(value), false, value);
	}
});

test("resolves annotated tags in a two-dot range and uses the first parent of a merge", async (t) => {
	const f = await fixture(t);
	await f.put("scope/common.txt", "common\n");
	await f.commit("root");
	await f.run("branch", "feature");
	await f.put("scope/main-only.txt", "only on base\n");
	const base = await f.commit("main");
	await f.run("tag", "-am", "base", "base-tag");
	await f.run("checkout", "-q", "feature");
	await f.put("scope/feature.txt", "only on head\n");
	const head = await f.commit("feature");
	const source = await f.source(range("base-tag", "feature"));
	const changes = await source.discover(signal());
	const { comparison, tree } = await changes.materialize({ signal: signal() });
	assert.deepEqual(comparison, { kind: "git-commits", repository: ".", base, head });
	assert.deepEqual(
		tree.entries.map(({ path, kind }) => [path, kind]),
		[
			["feature.txt", "added"],
			["main-only.txt", "deleted"],
		],
	);
	const deleted = await changes.fileDiff({ path: "main-only.txt", context: 3, signal: signal() });
	assert.equal(deleted.kind, "text");
	assert.deepEqual(deleted.baseline, { kind: "commit", oid: base });
	assert.match(deleted.patch, /^-only on base$/m);

	await f.run("checkout", "-q", "main");
	await f.run("merge", "--no-ff", "-qm", "merge: tracked feature", "feature");
	const merged = await f.run("rev-parse", "HEAD");
	const merge = await (await f.source(single(":/merge: tracked feature"))).discover(signal());
	const mergedResult = await merge.materialize({ signal: signal() });
	assert.deepEqual(mergedResult.comparison, { kind: "git-commits", repository: ".", base, head: merged });
	assert.deepEqual(
		mergedResult.tree.entries.map(({ path }) => path),
		["feature.txt"],
	);

	const ancestor = await (await f.source(single("HEAD~1"))).discover(signal());
	const previous = await ancestor.materialize({ signal: signal() });
	assert.deepEqual(
		previous.tree.entries.map(({ path }) => path),
		["main-only.txt"],
	);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("reads a SHA-256 root commit without storing an empty tree or blob", async (t) => {
	const f = await fixture(t, "sha256");
	await f.put("scope/root.md", "root ☃\n");
	const head = await f.commit("root");
	assert.equal(head.length, 64);
	const before = await snapshotFiles(f.checkout);
	const emptyObjects = [
		["hash-object", "-t", "tree", "/dev/null"],
		["hash-object", "-t", "blob", "/dev/null"],
	];
	for (const args of emptyObjects) {
		const oid = await f.run(...args);
		assert.ok(!before.has(`.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`));
	}
	const discovery = await (await f.source(single("HEAD"))).discover(signal());
	const { comparison, tree } = await discovery.materialize({ signal: signal(), markdownBytes: true });
	assert.deepEqual(comparison, { kind: "git-commits", repository: ".", base: null, head });
	assert.deepEqual(tree.nodes.get("root.md")?.markdownBytes, { base: null, current: Buffer.byteLength("root ☃\n") });
	const file = await discovery.fileDiff({ path: "root.md", context: "all", signal: signal() });
	assert.equal(file.kind, "text");
	assert.deepEqual(file.baseline, { kind: "empty-tree" });
	assert.match(file.patch, /^\+root ☃$/m);
	assert.deepEqual(file.comparison, comparison);
	const content = await discovery.fileContent({ path: "root.md", signal: signal() });
	assert.equal(content.kind, "text");
	assert.equal(content.side, "current");
	assert.equal(content.content, "root ☃\n");
	assert.deepEqual(content.comparison, comparison);
	assert.deepEqual(await discovery.fileDiff({ path: "missing.md", context: 3, signal: signal() }), {
		kind: "not_changed",
		comparison,
	});
	assert.deepEqual(await snapshotFiles(f.checkout), before);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("refuses a shallow head when its immutable first parent is absent", async (t) => {
	const f = await fixture(t);
	await f.put("scope/file.txt", "parent\n");
	const parent = await f.commit("parent");
	await f.put("scope/file.txt", "head\n");
	const head = await f.commit("head");
	await f.put(".git/shallow", `${head}\n`);
	await rm(join(f.checkout, ".git", "objects", parent.slice(0, 2), parent.slice(2)));
	const source = await f.source(single("HEAD"));
	await assert.rejects(source.discover(signal()), LocalGitComparisonError);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("uses a declared alias for a newline-bearing checkout and refuses a retargeted alias", async (t) => {
	const f = await fixture(t);
	const actual = "scope/actual\r\nrepo";
	await f.put(`${actual}/file.txt`, "nested content\n");
	await f.run("init", "--quiet", actual);
	await f.run("-C", actual, "add", "file.txt");
	await f.run("-C", actual, "-c", "user.name=Forge", "-c", "user.email=forge@example.test", "commit", "-qm", "root");
	const head = await f.run("-C", actual, "rev-parse", "HEAD");
	const alias = join(f.workspaceRoot, "alias");
	await symlink(join(f.checkout, actual), alias);
	const source = await f.source({ ...single("HEAD"), repository: "alias" }, f.git, [{ path: "." }, { path: "alias" }]);
	const discovery = await source.discover(signal());
	const { tree, comparison } = await discovery.materialize({ signal: signal() });
	assert.deepEqual(comparison, { kind: "git-commits", repository: "alias", base: null, head });
	assert.deepEqual(
		tree.entries.map(({ path, repo }) => ({ path, repo })),
		[{ path: "alias/file.txt", repo: "alias" }],
	);
	assert.equal(tree.nodes.get("alias")?.current?.repositoryRoot, "alias");
	assert.equal(tree.nodes.get("alias/file.txt")?.current?.repository, "alias");
	const file = await discovery.fileDiff({ path: "alias/file.txt", context: 3, signal: signal() });
	assert.equal(file.kind, "text");
	assert.match(file.patch, /\+nested content/);

	await f.run("init", "--quiet", "scope/replacement");
	await rm(alias);
	await symlink(join(f.workspaceRoot, "replacement"), alias);
	await assert.rejects(
		discovery.fileDiff({ path: "alias/file.txt", context: 3, signal: signal() }),
		LocalGitComparisonError,
	);
	await assert.rejects(
		source.discover(signal()),
		(error) => error instanceof LocalGitComparisonError && error.invalidatesPrevious,
	);
});

test("uses each finalized pair for literal paths, crossing renames, and directories", async (t) => {
	const f = await fixture(t, "sha256");
	const unusual = ':(literal):"name" 😀\n\t.md';
	await f.put("outside.txt", "incoming rename\n");
	await f.put("outside.bin", Buffer.from([0, 10]));
	await f.put("scope/outgoing.txt", "outgoing rename\n");
	await f.put("scope/child/from-child.txt", "nested rename\n");
	await f.put("scope/directory.md", "old file\n");
	await f.put(`scope/${unusual}`, "old\n");
	const base = await f.commit("base");
	await f.run("mv", "outside.txt", "scope/incoming.txt");
	await f.run("mv", "outside.bin", "scope/binary.bin");
	await f.run("mv", "scope/outgoing.txt", "outside-outgoing.txt");
	await f.run("mv", "scope/child/from-child.txt", "scope/inside.txt");
	await rm(join(f.workspaceRoot, "directory.md"));
	await f.put("scope/directory.md/child.txt", "new child\n");
	await f.put(`scope/${unusual}`, "pinned head ☃\n");
	const head = await f.commit("head");
	await f.run("-C", "scope/child", "init", "-q");
	await f.put(`scope/${unusual}`, "different working bytes\n");
	const source = await f.source(range(base, head), f.git, [{ path: "." }, { path: "child" }]);
	const discovery = await source.discover(signal());
	const { tree, currentByteSize } = await discovery.materialize({ signal: signal(), markdownBytes: true });
	assert.deepEqual(
		tree.entries.map(({ path, kind }) => [path, kind]),
		[
			[unusual, "modified"],
			["binary.bin", "added"],
			["directory.md", "deleted"],
			["directory.md/child.txt", "added"],
			["incoming.txt", "added"],
			["inside.txt", "added"],
			["outgoing.txt", "deleted"],
		],
	);
	const node = tree.nodes.get(unusual);
	assert.ok(node);
	assert.deepEqual(node.markdownBytes, {
		base: Buffer.byteLength("old\n"),
		current: Buffer.byteLength("pinned head ☃\n"),
	});
	assert.equal(await currentByteSize(node, signal()), Buffer.byteLength("pinned head ☃\n"));
	assert.equal(node.current?.codebase?.id, "review");
	assert.equal(tree.nodes.get("directory.md")?.current?.kind, "directory");
	const binary = await discovery.fileDiff({ path: "binary.bin", context: 3, signal: signal() });
	assert.equal(binary.kind, "unsupported");
	assert.equal(binary.reason, "binary");
	const binaryContent = await discovery.fileContent({ path: "binary.bin", signal: signal() });
	assert.equal(binaryContent.kind, "unsupported");
	assert.equal(binaryContent.reason, "binary");
	const deletedContent = await discovery.fileContent({ path: "outgoing.txt", signal: signal() });
	assert.equal(deletedContent.kind, "text");
	assert.equal(deletedContent.side, "base");
	assert.equal(deletedContent.content, "outgoing rename\n");
	const unusualContent = await discovery.fileContent({ path: unusual, signal: signal() });
	assert.equal(unusualContent.kind, "text");
	assert.equal(unusualContent.side, "current");
	assert.equal(unusualContent.content, "pinned head ☃\n");
	assert.deepEqual(binary.statistics, { added: 0, removed: 0, binary: true });
	assert.deepEqual(binary.statistics, tree.nodes.get("binary.bin")?.statistics);

	for (const [path, line, added, removed] of [
		[unusual, /^\+pinned head ☃$/m, 1, 1],
		["incoming.txt", /^\+incoming rename$/m, 1, 0],
		["inside.txt", /^\+nested rename$/m, 1, 0],
		["outgoing.txt", /^-outgoing rename$/m, 0, 1],
		["directory.md", /^-old file$/m, 0, 1],
	] as const) {
		const short = await discovery.fileDiff({ path, context: 3, signal: signal() });
		const full = await discovery.fileDiff({ path, context: "all", signal: signal() });
		assert.equal(short.kind, "text");
		assert.equal(full.kind, "text");
		assert.match(short.patch, line);
		assert.equal(short.patch, full.patch);
		assert.doesNotMatch(short.patch, /rename (from|to)|directory\.md\/child\.txt/);
		assert.deepEqual(short.statistics, { added, removed, binary: false });
		assert.deepEqual(short.statistics, tree.nodes.get(path)?.statistics);
	}
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("batches both pinned sides and reads bounded payloads lazily in one local scope", { timeout: 5000 }, async (t) => {
	const f = await fixture(t);
	const common = "kept\n".repeat(20);
	await f.put("scope/before.txt", `${common}old\n`);
	await f.put("scope/gone.txt", "gone\n");
	await f.put("scope/link", "file\n");
	const base = await f.commit("base");
	await f.run("mv", "scope/before.txt", "scope/after.txt");
	const headText = `${common}☃\r\n`;
	await f.put("scope/after.txt", headText);
	await f.run("rm", "scope/gone.txt", "scope/link");
	await symlink("after.txt", join(f.workspaceRoot, "link"));
	await f.put("scope/empty", "");
	await f.put("scope/binary", Buffer.from([0, 1]));
	await f.put("scope/late-nul", `${"a".repeat(8100)}\0`);
	await f.put("scope/invalid", Buffer.from([255]));
	const head = await f.commit("head");
	await f.put("scope/after.txt", "working tree\n");

	const metadata = new Set<string>();
	let batches = 0;
	const payloadLimits: (number | undefined)[] = [];
	let stall = false;
	const entered = Promise.withResolvers<AbortSignal | undefined>();
	const release = Promise.withResolvers<void>();
	t.after(() => release.resolve());
	const git: GitProcess = async (directory, args, options) => {
		if (dirname(directory) === f.scratchRoot) metadata.add(directory);
		if (args.includes("--batch-check=%(objecttype) %(objectsize)")) batches++;
		if (args.includes("cat-file") && args.includes("blob")) {
			payloadLimits.push(options?.maxStdoutBytes);
			if (stall) {
				entered.resolve(options?.signal);
				await release.promise;
			}
		}
		return f.git(directory, args, options);
	};
	const discovery = await (await f.source(range(base, head), git)).discover(signal());
	metadata.clear();
	const scoped = await discovery.withMaterialized({ signal: signal() }, async (scope) => {
		const { tree, byteSize, readText } = scope;
		function node(path: string) {
			const entry = tree.nodes.get(path);
			assert.ok(entry, path);
			return entry;
		}
		assert.deepEqual(scope.comparison, { kind: "git-commits", repository: ".", base, head });
		assert.equal(metadata.size, 1);
		assert.equal(batches, 1);
		const renamed = node("after.txt");
		assert.equal(renamed.from, "before.txt");
		assert.equal(renamed.markdownBytes, undefined);
		const bytes = Buffer.byteLength(headText);
		assert.equal(await scope.currentByteSize(renamed, signal()), bytes);
		assert.deepEqual(await byteSize(renamed, "current", signal()), { kind: "bytes", bytes });
		assert.deepEqual(await byteSize(node("gone.txt"), "base", signal()), { kind: "bytes", bytes: 5 });
		assert.deepEqual(await byteSize(node("binary"), "current", signal()), { kind: "bytes", bytes: 2 });
		for (const [path, side, reason] of [
			["empty", "base", "absent"],
			["gone.txt", "current", "absent"],
			["link", "current", "non_file"],
			["binary", "current", "binary"],
		] as const) {
			assert.deepEqual(await readText(node(path), side, { signal: signal() }), { kind: "unavailable", reason });
		}
		for (const side of ["base", "current"] as const) {
			assert.deepEqual(await readText(renamed, side, { signal: signal(), maxBytes: 4 }), {
				kind: "unavailable",
				reason: "too_large",
				limitBytes: 4,
			});
		}
		assert.deepEqual(payloadLimits, []);
		assert.equal(batches, 1);
		stall = true;
		const call = new AbortController();
		const pending = readText(renamed, "current", { signal: call.signal, maxBytes: bytes });
		const native = await entered.promise;
		stall = false;
		call.abort(new Error("cancel one blob"));
		release.resolve();
		await assert.rejects(pending, (error) => error === call.signal.reason);
		assert.equal(native?.reason, call.signal.reason);
		assert.deepEqual(payloadLimits, [bytes]);
		for (const [path, side, content] of [
			["after.txt", "base", `${common}old\n`],
			["after.txt", "current", headText],
			["gone.txt", "base", "gone\n"],
			["link", "base", "file\n"],
			["empty", "current", ""],
		] as const) {
			const bytes = Buffer.byteLength(content);
			assert.deepEqual(await readText(node(path), side, { signal: signal(), maxBytes: bytes }), {
				kind: "text",
				content,
				bytes,
			});
		}
		assert.equal(node("late-nul").statistics?.binary, false);
		for (const [path, reason, bytes] of [
			["late-nul", "binary", 8101],
			["invalid", "encoding", 1],
		] as const) {
			assert.deepEqual(await readText(node(path), "current", { signal: signal() }), {
				kind: "unavailable",
				reason,
				bytes,
			});
		}
		assert.equal(batches, 1);
		assert.equal(metadata.size, 1);
		return scope;
	});
	const file = scoped.tree.nodes.get("after.txt");
	assert.ok(file);
	await assert.rejects(scoped.readText(file, "current", { signal: signal() }), LocalGitComparisonError);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("translates missing local blobs inside use and closes suspended observations on outer abort", async (t) => {
	const f = await fixture(t);
	await f.put("scope/file.txt", "pinned\n");
	const head = await f.commit("root");
	const oid = await f.run("rev-parse", "HEAD:scope/file.txt");
	const discovery = await (await f.source(single(head))).discover(signal());
	const outer = new AbortController();
	const release = Promise.withResolvers<void>();
	t.after(() => release.resolve());
	let scoped: ScopedMaterializedComparison | undefined;
	const run = discovery.withMaterialized({ signal: outer.signal }, async (scope) => {
		const node = scope.tree.nodes.get("file.txt");
		assert.ok(node);
		await rm(join(f.checkout, ".git", "objects", oid.slice(0, 2), oid.slice(2)));
		await assert.rejects(scope.readText(node, "current", { signal: signal() }), LocalGitComparisonError);
		scoped = scope;
		outer.abort(new Error("stop analysis"));
		await release.promise;
	});
	await assert.rejects(run, (error) => error === outer.signal.reason);
	assert.ok(scoped);
	const node = scoped.tree.nodes.get("file.txt");
	assert.ok(node);
	await assert.rejects(scoped.currentByteSize(node, signal()), LocalGitComparisonError);
	await assert.rejects(scoped.byteSize(node, "current", signal()), LocalGitComparisonError);
	await assert.rejects(scoped.readText(node, "current", { signal: signal() }), LocalGitComparisonError);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("ignores checkout and global attributes while preserving non-CR whitespace", async (t) => {
	const f = await fixture(t);
	await f.put("scope/eol.md", "one\r\nlast\r\n");
	await f.put("scope/edited.md", "unchanged\r\nline  \r\nlast\r\n");
	await f.put("scope/indexed.md", "old\n");
	await f.put("scope/working.md", "old\n");
	await f.put("scope/global.md", "old\n");
	await f.put("scope/driver.md", "old\n");
	const base = await f.commit("base");
	await f.put("scope/eol.md", "one\nlast\n");
	await f.put("scope/edited.md", "unchanged\nline \nlast\n");
	for (const path of ["indexed", "working", "global", "driver"]) await f.put(`scope/${path}.md`, "new\n");
	const head = await f.commit("head");
	await f.put("scope/.gitattributes", "indexed.md -diff\n");
	await f.run("add", "scope/.gitattributes");
	await rm(join(f.workspaceRoot, ".gitattributes"));
	await f.put("scope/.gitattributes", "working.md -diff\n");
	await f.put(".git/info/attributes", "scope/edited.md -diff\nscope/driver.md diff=custom\n");
	await writeFile(f.attributes, "scope/global.md -diff\n");
	await f.run("config", "diff.custom.command", "false");
	await f.run("config", "diff.custom.textconv", "false");
	await f.put("scope/edited.md", "uncommitted\n");
	const before = await snapshotFiles(f.checkout);
	const discovery = await (await f.source(range(base, head))).discover(signal());
	const { tree } = await discovery.materialize({ signal: signal(), markdownBytes: true });
	for (const context of [3, "all"] as const) {
		const eol = await discovery.fileDiff({ path: "eol.md", context, signal: signal() });
		assert.equal(eol.kind, "metadata_only");
		assert.deepEqual(eol.statistics, { added: 0, removed: 0, binary: false });
		const edited = await discovery.fileDiff({ path: "edited.md", context, signal: signal() });
		assert.equal(edited.kind, "text");
		assert.match(edited.patch, /-line {2}\r\n\+line \n/);
		assert.doesNotMatch(edited.patch, /^[-+]unchanged/m);
		assert.deepEqual(edited.statistics, { added: 1, removed: 1, binary: false });
		for (const path of ["indexed", "working", "global", "driver"]) {
			const file = await discovery.fileDiff({ path: `${path}.md`, context, signal: signal() });
			assert.equal(file.kind, "text");
			assert.match(file.patch, /\+new\n/);
		}
	}
	assert.deepEqual(tree.nodes.get("eol.md")?.markdownBytes, {
		base: Buffer.byteLength("one\r\nlast\r\n"),
		current: Buffer.byteLength("one\nlast\n"),
	});
	assert.deepEqual(tree.nodes.get("edited.md")?.markdownBytes, {
		base: Buffer.byteLength("unchanged\r\nline  \r\nlast\r\n"),
		current: Buffer.byteLength("unchanged\nline \nlast\n"),
	});
	const eolContent = await discovery.fileContent({ path: "eol.md", signal: signal() });
	assert.equal(eolContent.kind, "text");
	assert.equal(eolContent.side, "current");
	assert.equal(eolContent.content, "one\nlast\n");
	assert.deepEqual(await snapshotFiles(f.checkout), before);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("refuses a clipped blob beyond the one-sided comparison input bound", async (t) => {
	const f = await fixture(t);
	await f.put("outside.txt", Buffer.alloc(16 * 1024 * 1024 + 1, 65));
	const base = await f.commit("base");
	await f.run("mv", "outside.txt", "scope/inside.txt");
	const head = await f.commit("head");
	const discovery = await (await f.source(range(base, head))).discover(signal());
	const refuses = (error: unknown) => error instanceof LocalGitComparisonError && /size limit/.test(error.message);
	await assert.rejects(discovery.fileDiff({ path: "inside.txt", context: 3, signal: signal() }), refuses);
	await assert.rejects(discovery.materialize({ signal: signal() }), refuses);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});

test("keeps local metadata until an aborted native read settles without blocking a peer", {
	timeout: 5000,
}, async (t) => {
	const f = await fixture(t);
	await f.put("scope/first.txt", "old\n");
	await f.put("scope/peer.txt", "old\n");
	const base = await f.commit("base");
	await f.put("scope/first.txt", "new\n");
	await f.put("scope/peer.txt", "new\n");
	const head = await f.commit("head");
	const entered = Promise.withResolvers<string>();
	const release = Promise.withResolvers<void>();
	t.after(() => release.resolve());
	const controller = new AbortController();
	const git: GitProcess = async (directory, args, options) => {
		if (args.includes("--numstat") && args.includes("scope/first.txt")) {
			entered.resolve(directory);
			await release.promise;
		}
		return f.git(directory, args, options);
	};
	const discovery = await (await f.source(range(base, head), git)).discover(signal());
	const result = discovery
		.fileDiff({ path: "first.txt", context: 3, signal: controller.signal })
		.catch((error: unknown) => error);
	const aborted = new Error("test cancelled");
	const metadata = await Promise.race([
		entered.promise,
		result.then((outcome) => {
			throw new Error("The selected read settled before its deferred Git command", { cause: outcome });
		}),
	]);
	try {
		assert.equal(dirname(metadata), f.scratchRoot);
		controller.abort(aborted);
		await access(join(metadata, "HEAD"));
		const peer = await discovery.fileDiff({ path: "peer.txt", context: 3, signal: signal() });
		assert.equal(peer.kind, "text");
		await access(join(metadata, "HEAD"));
	} finally {
		release.resolve();
	}
	assert.equal(await result, aborted);
	assert.deepEqual(await readdir(f.scratchRoot), []);
});
