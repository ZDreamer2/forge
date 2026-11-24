import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
	createGitProcess,
	FILE_PATCH_LIMIT,
	FILE_RAW_LIMIT,
	type GitProcess,
} from "../../../../../../lib/git/index.ts";
import { resolveRepositories } from "../../../../../workspace-repositories/index.ts";
import { createWorkingChanges } from "../index.ts";
import { countCharacterDelta } from "../internal/character-delta.ts";

const env = {
	PATH: "/usr/bin:/bin",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "Fixture",
	GIT_AUTHOR_EMAIL: "f@example.invalid",
	GIT_COMMITTER_NAME: "Fixture",
	GIT_COMMITTER_EMAIL: "f@example.invalid",
};
async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-characters-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env });
	git("init", "-q");
	const actual = createGitProcess(env);
	const repositories = await resolveRepositories(root, [{ path: "." }], actual);
	const source = (process: GitProcess = actual) =>
		createWorkingChanges({ root, repositories, codebases: [], git: process });
	const put = (path: string, data: string | Buffer) => writeFile(join(root, path), data);
	const commit = () => {
		git("add", ".");
		git("commit", "-qm", "base");
	};
	return { root, git, actual, source, put, commit };
}
function points(text: string) {
	return [...text].length;
}

test("zero-context framing counts payload code points, CR, BOM and EOF without reading syntax as headers", () => {
	const frame = "diff --git a/f b/f\n--- a/f\n+++ b/f\n";
	for (const [body, expected] of [
		["@@ -1 +1 @@\n-old\r\n\\ No newline at end of file\n+😀é\r\n\\ No newline at end of file\n", 0],
		["@@ -1 +1 @@ Ċ\r heading\n-a\n+\ufeffa\n", 1],
		["@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n", 1],
		["@@ -1 +1 @@\n-a\n+a\n\\ No newline at end of file\n", -1],
		["@@ -1 +1 @@\n-+\n+@@\n@@ -9 +9 @@\n-\\ No newline at end of file\n+--\n", -24],
	] as const)
		assert.equal(countCharacterDelta(Buffer.from(frame + body)), expected, body);
	assert.throws(() => countCharacterDelta(Buffer.alloc(0)));
	assert.throws(() => countCharacterDelta(Buffer.from("diff --git a/f b/f\n--- a/f\n")));
	for (const body of [
		"@@ -1 +1 @@\n-a\n",
		"@@ -1 +1 @@\n-a\n+b",
		"@@ -1 +1 @@\n-a\n+b\n+c\n",
		"\\ No newline at end of file\n",
		"@@ -1 +1 @@\n-a\n\\ No newline at end of file\n\\ No newline at end of file\n+b\n",
		"@@ -1 +1 @@\n a\n",
	])
		assert.throws(() => countCharacterDelta(Buffer.from(frame + body)));
	assert.equal(
		countCharacterDelta(Buffer.concat([Buffer.from(frame + "@@ -0,0 +1 @@\n+"), Buffer.from([255, 10])])),
		null,
	);
	assert.equal(countCharacterDelta(Buffer.from(frame + "@@ -0,0 +1 @@\n+\0\n")), null);
});

test("analysis opt-in observes HEAD versus effective working pairs, Unicode and canonical Markdown eligibility", async (t) => {
	const { root, git, source, put, commit } = await fixture(t);
	const old = "\ufeff😀é\r\nlast\r";
	await put("unicode.MD", old);
	await put("delete.md", "gone\n");
	await put("equal.txt", "same\n".repeat(20));
	await put("out.md", "out\n".repeat(20));
	await put("edit.txt", "line\n".repeat(30));
	await put("recreated.md", "old\n");
	await put("folder.md", "file\n");
	await symlink("old", join(root, "link.md"));
	await put("file-link.md", "before\n");
	await symlink("old", join(root, "link-file.md"));
	commit();
	await put("unicode.MD", "staged\n");
	git("add", "unicode.MD");
	const current = "\ufeff😀😀é\r\nlast";
	await put("unicode.MD", current);
	await rm(join(root, "delete.md"));
	git("mv", "equal.txt", "equal.md");
	git("mv", "out.md", "out.txt");
	git("mv", "edit.txt", "edit.md");
	await put("edit.md", "line\n".repeat(29) + "longer\n");
	git("rm", "-q", "recreated.md");
	await put("recreated.md", "newer\n");
	await rm(join(root, "folder.md"));
	await mkdir(join(root, "folder.md"));
	await put("folder.md/child", "child\n");
	await rm(join(root, "link.md"));
	await symlink("/outside/unreadable", join(root, "link.md"));
	await rm(join(root, "file-link.md"));
	await symlink("target", join(root, "file-link.md"));
	await rm(join(root, "link-file.md"));
	await put("link-file.md", "regular\n");
	await put("empty.md", "");
	await put("new.md", "😀\n");
	await put("plain.txt", "text\n");
	const index = await readFile(join(root, ".git/index"));
	const s = source(),
		discovery = await s.discover();
	const light = await s.materialize(discovery);
	assert.ok([...light.entries].every((n) => n.characterDelta === undefined));
	const tree = await s.materialize(discovery, undefined, { characterDeltas: true });
	const delta = (path: string) => tree.nodes.get(path)?.characterDelta;
	assert.equal(delta("unicode.MD"), points(current) - points(old));
	assert.equal(delta("delete.md"), -5);
	assert.equal(delta("equal.md"), 0);
	assert.equal(delta("edit.md"), 2);
	assert.equal(delta("recreated.md"), 2);
	assert.equal(delta("empty.md"), 0);
	assert.equal(delta("new.md"), 2);
	assert.equal(delta("link.md"), points("/outside/unreadable") - 3);
	assert.equal(delta("file-link.md"), -1);
	assert.equal(delta("link-file.md"), 5);
	for (const path of ["out.txt", "plain.txt", "folder.md", "."]) assert.equal(delta(path), undefined, path);
	assert.deepEqual(await readFile(join(root, ".git/index")), index);
});

test("normalization and captured descriptors preserve filters, CRLF and recreated-index policy", async (t) => {
	const { root, git, source, put, commit } = await fixture(t);
	git("config", "filter.prefix.clean", "printf 'prefix\\n'; cat");
	git("config", "filter.prefix.required", "true");
	await put(".gitattributes", "*.md filter=prefix text eol=crlf\n");
	await put("ordinary.md", "old\r\n");
	await put("recreated.md", "old\r\n");
	commit();
	await rm(join(root, ".gitattributes"));
	await put("ordinary.md", "newer\r\n");
	git("rm", "-q", "recreated.md");
	await put("recreated.md", "newer\r\n");
	const s = source(),
		d = await s.discover();
	const tree = await s.materialize(d, undefined, { characterDeltas: true });
	assert.equal(tree.nodes.get("ordinary.md")?.characterDelta, 2);
	// Reconciliation deliberately lacks removed source-index fallback attributes.
	assert.equal(tree.nodes.get("recreated.md")?.characterDelta, -4);
});

test("unborn additions, unavailable content and metadata equality retain their distinct meanings", async (t) => {
	const { root, git, source, put, commit } = await fixture(t);
	await put("first.md", "😀\r");
	git("config", "core.quotePath", "false");
	await put("empty-\u2028-\u2029.md", "");
	assert.equal(
		(await source().collect(undefined, { characterDeltas: true })).nodes.get("empty-\u2028-\u2029.md")?.characterDelta,
		0,
	);
	assert.equal((await source().collect(undefined, { characterDeltas: true })).nodes.get("first.md")?.characterDelta, 2);
	await put(".gitattributes", "forced.md diff\nunchanged.md diff\nmetadata.md diff\nbinary.md -diff\n");
	await put("forced.md", "old\n");
	await put("binary.md", "old\n");
	const tail = Buffer.concat([Buffer.from("same\n".repeat(20)), Buffer.from([255, 0, 10])]);
	await put("unchanged.md", Buffer.concat([Buffer.from("old\n"), tail]));
	await put("metadata.md", Buffer.from([255, 0, 10]));
	await put("same.txt", Buffer.from([255, 0, 10]));
	commit();
	await put("forced.md", Buffer.from([255, 10]));
	await put("binary.md", "new\n");
	await put("unchanged.md", Buffer.concat([Buffer.from("newer\n"), tail]));
	await chmod(join(root, "metadata.md"), 0o755);
	git("mv", "same.txt", "same.md");
	let binaryPatches = 0;
	const actual = createGitProcess(env);
	const observed: GitProcess = (cwd, args, options) => {
		if (args.includes("--text") && args.some((a) => a.includes("binary.md"))) binaryPatches++;
		return actual(cwd, args, options);
	};
	let tree = await source(observed).collect(undefined, { characterDeltas: true });
	assert.equal(tree.nodes.get("forced.md")?.characterDelta, null);
	assert.equal(tree.nodes.get("binary.md")?.characterDelta, null);
	assert.equal(binaryPatches, 0);
	assert.equal(tree.nodes.get("unchanged.md")?.characterDelta, 2);
	assert.equal(tree.nodes.get("metadata.md")?.characterDelta, 0);
	assert.equal(tree.nodes.get("same.md")?.characterDelta, 0);
	await put("forced.md", "NUL\0\n");
	tree = await source().collect(undefined, { characterDeltas: true });
	assert.equal(tree.nodes.get("forced.md")?.characterDelta, null);
});

test("raw and final-patch refusals are unavailable while required Git failures remain operation failures", async (t) => {
	const { put, commit, source, actual } = await fixture(t);
	await put("base", "base\n");
	commit();
	await put("raw.md", "x".repeat(FILE_RAW_LIMIT + 1));
	await put("patch.md", "x".repeat(FILE_PATCH_LIMIT));
	let tree = await source().collect(undefined, { characterDeltas: true });
	assert.equal(tree.nodes.get("raw.md")?.characterDelta, null);
	assert.equal(tree.nodes.get("patch.md")?.characterDelta, null);
	const failed: GitProcess = (cwd, args, options) => {
		if (args.includes("--unified=0")) return Promise.reject(new Error("required acquisition failed"));
		return actual(cwd, args, options);
	};
	await put("small.md", "small\n");
	const s = source(failed),
		d = await s.discover();
	await s.materialize(d);
	await assert.rejects(s.materialize(d, undefined, { characterDeltas: true }), /Change collection failed/);
	tree = await s.materialize(d);
	assert.equal(tree.nodes.get("small.md")?.characterDelta, undefined);
});

test("acquired pre-hunk truncation fails analysis instead of establishing metadata-only zero", async (t) => {
	const { source, actual, put, commit } = await fixture(t);
	await put("file.md", "before\n");
	commit();
	await put("file.md", "after\n");
	let stdout = "";
	const controlled: GitProcess = (cwd, args, options) =>
		args.includes("--unified=0")
			? Promise.resolve({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) })
			: actual(cwd, args, options);
	const s = source(controlled),
		d = await s.discover();
	for (const frame of [
		"diff --git a/file.md b/file.md\n--- a/file.md\n+++ b/file.md\n",
		"diff --git a/file.md b/file.md\n@@",
		"diff --git a/file.md b/file.md\nindex abc..def",
	]) {
		stdout = frame;
		await assert.rejects(s.materialize(d, undefined, { characterDeltas: true }), /Change collection failed/);
	}
	// Complete metadata and empty output remain accepted source evidence of no payload change.
	for (const frame of [
		"",
		"diff --git a/file.md b/file.md\nold mode 100644\nnew mode 100755\nindex abc..def 100755\n",
	]) {
		stdout = frame;
		assert.equal(
			(await s.materialize(d, undefined, { characterDeltas: true })).nodes.get("file.md")?.characterDelta,
			0,
		);
	}
});
