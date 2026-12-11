import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createGitProcess, FILE_CONTENT_LIMIT } from "../../../../../../lib/git/index.ts";
import { SourceForbiddenError } from "../../../source-errors.ts";
import { createWorkingChanges } from "../internal/collect.ts";

const env = {
	PATH: "/usr/bin:/bin",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "Forge",
	GIT_AUTHOR_EMAIL: "forge@example.test",
	GIT_COMMITTER_NAME: "Forge",
	GIT_COMMITTER_EMAIL: "forge@example.test",
};

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-working-md-content-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env });
	git("init", "-q", "--initial-branch=main");
	const source = createWorkingChanges({
		root,
		repositories: [{ path: ".", status: "available", gitRoot: root }],
		codebases: [],
		git: createGitProcess(env),
	});
	return { root, git, source };
}

test("working markdownBytes measures base and current UTF-8 byte sizes across change kinds", async (t) => {
	const { root, git, source } = await fixture(t);
	await writeFile(join(root, "modified.md"), "before\n");
	await writeFile(join(root, "deleted.md"), "removed 😀\n");
	await writeFile(join(root, "old-name.md"), "unchanged rename\n");
	await writeFile(join(root, "from-txt.txt"), "promoted\n");
	await writeFile(join(root, "to-txt.md"), "demoted\n");
	await writeFile(join(root, "note.txt"), "plain\n");
	git("add", ".");
	git("commit", "-qm", "base");

	await writeFile(join(root, "modified.md"), "after updated 😀\n");
	await writeFile(join(root, "added.MD"), "new file\n");
	await rm(join(root, "deleted.md"));
	git("mv", "old-name.md", "renamed.md");
	git("mv", "from-txt.txt", "renamed-in.md");
	git("mv", "to-txt.md", "renamed-out.txt");
	await writeFile(join(root, "note.txt"), "plain updated\n");
	await writeFile(join(root, "binary.md"), Buffer.from([0, 1, 2, 3]));
	await symlink("target-link.md", join(root, "link.md"));

	const tree = await source.collect(undefined, { markdownBytes: true });
	assert.deepEqual(tree.nodes.get("modified.md")?.markdownBytes, {
		base: Buffer.byteLength("before\n"),
		current: Buffer.byteLength("after updated 😀\n"),
	});
	assert.deepEqual(tree.nodes.get("added.MD")?.markdownBytes, {
		base: null,
		current: Buffer.byteLength("new file\n"),
	});
	assert.deepEqual(tree.nodes.get("deleted.md")?.markdownBytes, {
		base: Buffer.byteLength("removed 😀\n"),
		current: null,
	});
	assert.deepEqual(tree.nodes.get("renamed.md")?.markdownBytes, {
		base: Buffer.byteLength("unchanged rename\n"),
		current: Buffer.byteLength("unchanged rename\n"),
	});
	assert.deepEqual(tree.nodes.get("renamed-in.md")?.markdownBytes, {
		base: Buffer.byteLength("promoted\n"),
		current: Buffer.byteLength("promoted\n"),
	});
	assert.equal(tree.nodes.get("renamed-out.txt")?.markdownBytes, undefined);
	assert.equal(tree.nodes.get("note.txt")?.markdownBytes, undefined);
	assert.equal(tree.nodes.get("binary.md")?.markdownBytes, null);
	assert.deepEqual(tree.nodes.get("link.md")?.markdownBytes, {
		base: null,
		current: Buffer.byteLength("target-link.md"),
	});
});

test("working fileContent returns current or baseline text, supports metadata-only renames, and enforces limits", async (t) => {
	const { root, git, source } = await fixture(t);
	await writeFile(join(root, "modified.ts"), "export const v = 1;\n");
	await writeFile(join(root, "deleted.md"), "# Deleted\n\nBaseline body.\n");
	await writeFile(join(root, "rename-src.md"), "# Pure rename\n");
	await writeFile(join(root, "unchanged.txt"), "same\n");
	await writeFile(join(root, "dir-transition.md"), "was file\n");
	git("add", ".");
	git("commit", "-qm", "base");
	const indexBefore = await readFile(join(root, ".git", "index"));

	await writeFile(join(root, "modified.ts"), "export const v = 2;\n");
	await writeFile(join(root, "added.md"), "# Added\n");
	await rm(join(root, "deleted.md"));
	git("mv", "rename-src.md", "rename-dst.md");
	await writeFile(join(root, "binary.bin"), Buffer.from([0, 2, 3]));
	await writeFile(join(root, "invalid-utf8.txt"), Buffer.from([0xff, 0xfe, 10]));
	await writeFile(join(root, "oversized.txt"), "x".repeat(FILE_CONTENT_LIMIT + 1));
	await symlink("symlink-target", join(root, "link.txt"));
	await rm(join(root, "dir-transition.md"));
	await mkdir(join(root, "dir-transition.md"));
	await writeFile(join(root, "dir-transition.md/child.txt"), "child\n");
	const indexAfterSetup = await readFile(join(root, ".git", "index"));

	const tree = await source.collect();
	const modified = await source.fileContent(tree, "modified.ts");
	assert.equal(modified.kind, "text");
	assert.equal(modified.side, "current");
	assert.equal(modified.content, "export const v = 2;\n");

	const added = await source.fileContent(tree, "added.md");
	assert.equal(added.kind, "text");
	assert.equal(added.side, "current");
	assert.equal(added.content, "# Added\n");

	const deleted = await source.fileContent(tree, "deleted.md");
	assert.equal(deleted.kind, "text");
	assert.equal(deleted.side, "base");
	assert.equal(deleted.content, "# Deleted\n\nBaseline body.\n");

	// Metadata-only rename still yields full text in View mode.
	assert.equal((await source.fileDiff(tree, "rename-dst.md")).kind, "metadata_only");
	const renamed = await source.fileContent(tree, "rename-dst.md");
	assert.equal(renamed.kind, "text");
	assert.equal(renamed.side, "current");
	assert.equal(renamed.from, "rename-src.md");
	assert.equal(renamed.content, "# Pure rename\n");

	const link = await source.fileContent(tree, "link.txt");
	assert.equal(link.kind, "text");
	assert.equal(link.side, "current");
	assert.equal(link.content, "symlink-target");

	const binary = await source.fileContent(tree, "binary.bin");
	assert.equal(binary.kind, "unsupported");
	assert.equal(binary.reason, "binary");

	const invalid = await source.fileContent(tree, "invalid-utf8.txt");
	assert.equal(invalid.kind, "unsupported");
	assert.equal(invalid.reason, "encoding");

	const oversized = await source.fileContent(tree, "oversized.txt");
	assert.equal(oversized.kind, "unsupported");
	assert.equal(oversized.reason, "too_large");
	assert.equal(oversized.limitBytes, FILE_CONTENT_LIMIT);

	const unchanged = await source.fileContent(tree, "unchanged.txt");
	assert.equal(unchanged.kind, "not_changed");

	// Directory transition where old file became a directory returns deleted baseline.
	const dirTransition = await source.fileContent(tree, "dir-transition.md");
	assert.equal(dirTransition.kind, "text");
	assert.equal(dirTransition.side, "base");
	assert.equal(dirTransition.content, "was file\n");

	// Outside repository / forbidden paths fail cleanly.
	await assert.rejects(source.fileContent(tree, "../escape.txt"), SourceForbiddenError);

	// Reads preserve Git index bytes.
	assert.deepEqual(await readFile(join(root, ".git", "index")), indexAfterSetup);
	assert.notDeepEqual(indexAfterSetup, indexBefore);
});
