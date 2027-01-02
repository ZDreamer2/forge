import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { InvalidComparisonSelectionError, SourceForbiddenError } from "../../../source-errors.ts";
import { createChunkPlanComparison } from "../index.ts";

const signal = () => new AbortController().signal;
async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-plan-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	execFileSync("git", ["-C", root, "init", "-q"]);
	const planPath = "plans/01/ChunkPlan.md";
	async function put(path: string, value: string | Buffer) {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), value);
	}
	async function plan(rows: string) {
		await put(planPath, `# Plan\n\n## Files\n\n${rows}\n\n## Notes\nignored\n`);
	}
	function source(repositories = [{ path: "." as string, status: "available" as const, gitRoot: root }]) {
		return createChunkPlanComparison({ root, repositories, codebases: [], planPath });
	}
	return { root, put, plan, source, planPath };
}
const row = (action: string, path: string, notes = "  - Literal 😀 `code` [notes](https://example.com)\n") =>
	`- ${action} \`${path}\`\n${notes}`;

test("all actions preserve synthetic bytes, lines, Unicode and same-materialization sizes", async (t) => {
	const f = await fixture(t);
	await f.put("update.md", "\uFEFFold\r\nlast\r");
	await f.put("delete.md", "gone\n😀");
	await f.put("empty.md", "");
	await f.plan(
		row("CREATE", "new.md") +
			row("UPDATE", "update.md") +
			row("DELETE", "delete.md") +
			row("DELETE", "empty.md") +
			row("DELETE", "missing.md"),
	);
	const discovery = await f.source().discover(signal());
	const result = await discovery.materialize({ signal: signal(), markdownBytes: true });
	assert.deepEqual(
		result.tree.entries.map((entry) => entry.path),
		["new.md", "update.md", "delete.md", "empty.md"],
	);
	assert.deepEqual(result.tree.totals(), { added: 2, removed: 2 });
	assert.deepEqual(
		result.diagnostics?.map((d) => ["path" in d ? d.path : d.entry, d.action, d.code]),
		[["missing.md", "DELETE", "unreadable"]],
	);
	assert.equal(result.comparison?.kind, "chunk-plan");
	assert.equal(result.comparison.planPath, f.planPath);
	const notes = "  - Literal 😀 `code` [notes](https://example.com)\n";
	for (const path of ["new.md", "update.md"]) {
		const node = result.tree.nodes.get(path);
		assert.ok(node);
		const expectedCurrent = Buffer.byteLength(notes + (path === "update.md" ? "\uFEFFold\r\nlast\r" : ""));
		assert.equal(await result.currentByteSize(node, signal()), expectedCurrent);
		assert.deepEqual(node.markdownBytes, {
			base: path === "update.md" ? Buffer.byteLength("\uFEFFold\r\nlast\r") : null,
			current: expectedCurrent,
		});
		await assert.rejects(result.currentByteSize({ ...node }, signal()));
	}
	assert.deepEqual(result.tree.nodes.get("delete.md")?.markdownBytes, {
		base: Buffer.byteLength("gone\n😀"),
		current: null,
	});
	const { scoped, created } = await discovery.withMaterialized({ signal: signal() }, async (scoped) => {
		const created = scoped.tree.nodes.get("new.md");
		assert.ok(created);
		assert.equal(await scoped.currentByteSize(created, signal()), Buffer.byteLength(notes));
		const synthetic = { kind: "unavailable", reason: "synthetic" };
		assert.deepEqual(await scoped.byteSize(created, "base", signal()), synthetic);
		assert.deepEqual(await scoped.readText(created, "current", { signal: signal() }), synthetic);
		return { scoped, created };
	});
	await assert.rejects(scoped.currentByteSize(created, signal()), /closed/);
	await assert.rejects(scoped.byteSize(created, "base", signal()), /closed/);
	await assert.rejects(scoped.readText(created, "current", { signal: signal() }), /closed/);
	await f.put("update.md", "new local bytes");
	const updateNode = result.tree.nodes.get("update.md");
	assert.ok(updateNode);
	assert.equal(await result.currentByteSize(updateNode, signal()), Buffer.byteLength(notes + "\uFEFFold\r\nlast\r"));
	const patch = await discovery.fileDiff({ path: "delete.md", context: 3, signal: signal() });
	assert.equal(patch.kind, "text");
	if (patch.kind !== "text") return;
	assert.equal(
		patch.patch,
		"diff --git a/delete.md b/delete.md\n--- a/delete.md\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-gone\n-😀\n\\ No newline at end of file\n",
	);
	assert.equal(patch.base.mode, undefined);
	assert.deepEqual(patch.baseline, { kind: "synthetic", planPath: f.planPath });
	assert.equal((await discovery.fileDiff({ path: "empty.md", context: 3, signal: signal() })).kind, "metadata_only");
	const failed = await discovery.fileDiff({ path: "missing.md", context: 3, signal: signal() });
	assert.equal(failed.kind, "unavailable");
	assert.ok(!("statistics" in failed));
	assert.equal(
		(await discovery.fileDiff({ path: "outside-membership.md", context: 3, signal: signal() })).kind,
		"not_changed",
	);

	// Verify full-file synthetic content reads for CREATE, UPDATE, DELETE, empty DELETE, unavailable, and absent paths.
	const createdContent = await discovery.fileContent({ path: "new.md", signal: signal() });
	assert.equal(createdContent.kind, "text");
	if (createdContent.kind === "text") {
		assert.equal(createdContent.side, "current");
		assert.equal(createdContent.content, notes);
	}
	const updatedContent = await discovery.fileContent({ path: "update.md", signal: signal() });
	assert.equal(updatedContent.kind, "text");
	if (updatedContent.kind === "text") {
		assert.equal(updatedContent.side, "current");
		assert.equal(updatedContent.content, `${notes}new local bytes`);
	}
	const deletedContent = await discovery.fileContent({ path: "delete.md", signal: signal() });
	assert.equal(deletedContent.kind, "text");
	if (deletedContent.kind === "text") {
		assert.equal(deletedContent.side, "base");
		assert.equal(deletedContent.content, "gone\n😀");
	}
	const emptyDeletedContent = await discovery.fileContent({ path: "empty.md", signal: signal() });
	assert.equal(emptyDeletedContent.kind, "text");
	if (emptyDeletedContent.kind === "text") {
		assert.equal(emptyDeletedContent.side, "base");
		assert.equal(emptyDeletedContent.content, "");
	}
	assert.equal((await discovery.fileContent({ path: "missing.md", signal: signal() })).kind, "unavailable");
	assert.equal((await discovery.fileContent({ path: "outside-membership.md", signal: signal() })).kind, "not_changed");
});

test("literal notes and CRLF/BOM/EOF baselines produce bounded short/all prefix patches", async (t) => {
	const f = await fixture(t);
	await f.put("space # ü\t.md", "\uFEFFa\r\nb\r\nc\r\nd\r");
	await f.plan(row("UPDATE", "space # ü\t.md", "  - purpose `x`\r\n    [literal](do-not-open)\r\n"));
	const d = await f.source().discover(signal());
	const short = await d.fileDiff({ path: "space # ü\t.md", context: 3, signal: signal() });
	const full = await d.fileDiff({ path: "space # ü\t.md", context: "all", signal: signal() });
	assert.equal(short.kind, "text");
	assert.equal(full.kind, "text");
	if (short.kind !== "text" || full.kind !== "text") return;
	assert.match(
		short.patch,
		/@@ -1,3 \+1,5 @@\n\+ {2}- purpose `x`\n\+ {4}\[literal\]\(do-not-open\)\n \uFEFFa\r\n b\r\n c\r\n$/,
	);
	assert.match(short.patch, /^diff --git "a\/space # \\303\\274\\t.md" "b\/space # \\303\\274\\t.md"/);
	assert.match(full.patch, / d\r\n\\ No newline at end of file\n$/);
	assert.deepEqual(short.statistics, { added: 2, removed: 0, binary: false });
});

test("document-relative Markdown destinations decode once, retain notes, and normalize in-workspace parents", async (t) => {
	const f = await fixture(t);
	await f.plan(
		"Prose is harmless.\n\n- CREATE [description](<../../new%20ü%23%25.md>)\n  - [literal](https://example.com)\n",
	);
	const d = await f.source().discover(signal());
	const result = await d.materialize({ signal: signal() });
	assert.equal(result.tree.entries[0]?.path, "new ü#%.md");
	const file = await d.fileDiff({ path: "new ü#%.md", context: 3, signal: signal() });
	assert.equal(file.kind, "text");
	if (file.kind === "text") assert.match(file.patch, /\+ {2}- \[literal\]\(https:\/\/example.com\)/);
});

test("ambiguous or unsupported plans fail explicitly without choosing entries", async (t) => {
	const f = await fixture(t);
	for (const rows of [
		"- RENAME `x`\n  - note\n",
		"* UPDATE `x`\n  - note\n",
		"-MOVE `x`\n  - note\n",
		row("CREATE", "a") + row("UPDATE", "a"),
		row("CREATE", "a") + row("CREATE", "a/b"),
		"- CREATE `x`\n",
		"- CREATE [remote](https://example.com/x)\n  - notes\n",
		"- CREATE [query](../x?y)\n  - notes\n",
	]) {
		await f.plan(rows);
		await assert.rejects(f.source().discover(signal()), InvalidComparisonSelectionError);
	}
	await f.put(f.planPath, "## Files\n" + row("CREATE", "a") + "## Files\n" + row("CREATE", "b"));
	await assert.rejects(f.source().discover(signal()), InvalidComparisonSelectionError);
	await f.put(f.planPath, "# no Files\n");
	await assert.rejects(f.source().discover(signal()), InvalidComparisonSelectionError);
	await f.put(f.planPath, "## Files\n" + Array.from({ length: 1025 }, (_, i) => row("CREATE", `file-${i}`)).join(""));
	await assert.rejects(f.source().discover(signal()), InvalidComparisonSelectionError);
});

test("entry refusal keeps valid siblings and rejects collisions, missing baselines, text and size limits", async (t) => {
	const f = await fixture(t);
	await f.put("collision", "exists");
	await f.put("invalid.md", Buffer.from([255]));
	await f.put("nul.md", "a\0b");
	await f.put("large.md", "a".repeat(8 * 1024 * 1024 + 1));
	await f.put("patch.md", "a".repeat(4 * 1024 * 1024));
	await mkdir(join(f.root, "directory"));
	await symlink("missing-target", join(f.root, "dangling"));
	await f.plan(
		row("CREATE", "valid.md") +
			row("CREATE", "collision") +
			row("UPDATE", "missing") +
			row("UPDATE", "invalid.md") +
			row("UPDATE", "nul.md") +
			row("UPDATE", "large.md") +
			row("DELETE", "patch.md") +
			row("CREATE", "directory") +
			row("CREATE", "dangling"),
	);
	const d = await f.source().discover(signal());
	const result = await d.materialize({ signal: signal(), markdownBytes: true });
	assert.deepEqual(
		result.tree.entries.map((entry) => entry.path),
		["valid.md"],
	);
	assert.deepEqual(
		result.diagnostics?.map((d) => d.code),
		["collision", "unreadable", "encoding", "binary", "too_large", "too_large", "collision", "collision"],
	);
	// A selected sibling does not attempt any unrelated acquisition, even after it disappears.
	await rm(join(f.root, "large.md"));
	assert.equal((await d.fileDiff({ path: "valid.md", context: 3, signal: signal() })).kind, "text");
	assert.equal(await readFile(join(f.root, "collision"), "utf8"), "exists");
});

test("workspace and repository boundaries reject symlinks, undeclared clones, missing participants and traversal", async (t) => {
	const f = await fixture(t);
	await f.put("ordinary/file.md", "local");
	await symlink(join(f.root, "ordinary"), join(f.root, "link"));
	await symlink(join(f.root, "ordinary/file.md"), join(f.root, "leaf.md"));
	await f.put("clone/file.md", "private");
	execFileSync("git", ["-C", join(f.root, "clone"), "init", "-q"]);
	await f.put("missing/file.md", "unavailable participant");
	await f.plan(
		row("UPDATE", "link/file.md") +
			row("UPDATE", "leaf.md") +
			row("UPDATE", "clone/file.md") +
			row("UPDATE", "missing/file.md") +
			row("CREATE", "../outside.md") +
			row("CREATE", "new/ancestors/file.md"),
	);
	const source = createChunkPlanComparison({
		root: f.root,
		planPath: f.planPath,
		codebases: [],
		repositories: [
			{ path: ".", status: "available", gitRoot: f.root },
			{ path: "missing", status: "missing" },
		],
	});
	const d = await source.discover(signal());
	const result = await d.materialize({ signal: signal() });
	assert.deepEqual(
		result.tree.entries.map((entry) => entry.path),
		["new/ancestors/file.md"],
	);
	assert.equal(result.diagnostics?.length, 5);
	assert.ok(result.diagnostics?.every((d) => d.code === "forbidden"));
	await rm(join(f.root, f.planPath));
	await symlink(join(f.root, "ordinary/file.md"), join(f.root, f.planPath));
	await assert.rejects(source.discover(signal()), SourceForbiddenError);
});

test("retained discovery freezes membership/notes while baselines and boundaries remain live", async (t) => {
	const f = await fixture(t);
	await f.put("data.md", "before\n");
	await f.plan(row("UPDATE", "data.md", "  - first notes\n"));
	const source = f.source();
	const d = await source.discover(signal());
	await f.plan(row("CREATE", "other.md", "  - second notes\n"));
	await f.put("data.md", "after\n");
	const file = await d.fileDiff({ path: "data.md", context: "all", signal: signal() });
	assert.equal(file.kind, "text");
	if (file.kind === "text") assert.match(file.patch, /\+ {2}- first notes\n after\n$/);
	assert.equal(
		(await (await source.discover(signal())).materialize({ signal: signal() })).tree.entries[0]?.path,
		"other.md",
	);
	await f.plan(row("CREATE", "new/file.md"));
	const live = await source.discover(signal());
	await mkdir(join(f.root, "new"));
	execFileSync("git", ["-C", join(f.root, "new"), "init", "-q"]);
	assert.equal((await live.materialize({ signal: signal() })).diagnostics?.[0]?.code, "forbidden");
});

test("cancellation drains a controlled in-flight read and unknown failures do not become diagnostics", async (t) => {
	const f = await fixture(t);
	await f.put("data.md", "baseline\n");
	await f.plan(row("UPDATE", "data.md"));
	const d = await f.source().discover(signal());
	const handle = await open(join(f.root, "data.md"), "r");
	const prototype = Object.getPrototypeOf(handle);
	const original = prototype.read;
	await handle.close();
	let enter!: () => void;
	const entered = new Promise<void>((resolve) => {
		enter = resolve;
	});
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let block = true;
	const mocked = t.mock.method(prototype, "read", async function (this: unknown, ...args: unknown[]) {
		if (block) {
			block = false;
			enter();
			await gate;
		}
		return await Reflect.apply(original, this, args);
	});
	const controller = new AbortController();
	const pending = d.materialize({ signal: controller.signal });
	await entered;
	controller.abort(new Error("cancel during read"));
	const independent = await d.fileDiff({ path: "data.md", context: 3, signal: signal() });
	assert.equal(independent.kind, "text");
	release();
	await assert.rejects(pending, /cancel during read/);
	mocked.mock.restore();
	t.mock.method(prototype, "read", async () => {
		throw new Error("invariant failure");
	});
	await assert.rejects(d.materialize({ signal: signal() }), /invariant failure/);
	await assert.rejects(d.fileDiff({ path: "data.md", context: 3, signal: signal() }), /invariant failure/);
});

test("plan, synthetic-current and expanded-patch byte limits remain separate", async (t) => {
	const f = await fixture(t);
	await f.put(f.planPath, "a".repeat(1024 * 1024 + 1));
	await assert.rejects(f.source().discover(signal()), /acquisition limit/);
	await f.put("max.md", "a".repeat(8 * 1024 * 1024));
	await f.plan(row("UPDATE", "max.md"));
	const overCurrent = await (await f.source().discover(signal())).materialize({ signal: signal() });
	assert.equal(overCurrent.diagnostics?.[0]?.code, "too_large");
	await f.put("long.md", "a".repeat(4 * 1024 * 1024));
	await f.plan(row("UPDATE", "long.md"));
	const d = await f.source().discover(signal());
	// Its one baseline line is required context, so short and full both refuse oversized patches.
	assert.equal((await d.fileDiff({ path: "long.md", context: 3, signal: signal() })).kind, "unavailable");
	// Text fits, but the prefixes alone push the full patch over its byte limit.
	await f.put("long.md", "\n".repeat(3 * 1024 * 1024));
	const short = await d.fileDiff({ path: "long.md", context: 3, signal: signal() });
	assert.equal(short.kind, "text");
	assert.ok(short.patch.endsWith(" \n \n \n"));
	const full = await d.fileDiff({ path: "long.md", context: "all", signal: signal() });
	assert.equal(full.kind, "unavailable");
	assert.equal(full.diagnostic.code, "too_large");
});

test("containing Git roots and declared nested repositories keep their actual participation", async (t) => {
	const f = await fixture(t);
	await mkdir(join(f.root, "workspace"));
	const root = join(f.root, "workspace");
	await writeFile(join(root, "ChunkPlan.md"), "## Files\n" + row("CREATE", "file.md"));
	const source = createChunkPlanComparison({
		root,
		planPath: "ChunkPlan.md",
		repositories: [{ path: ".", status: "available", gitRoot: f.root }],
		codebases: [],
	});
	const discovery = await source.discover(signal());
	assert.equal((await discovery.materialize({ signal: signal() })).tree.entries[0]?.repo, ".");
	execFileSync("git", ["-C", root, "init", "-q"]);
	assert.equal((await discovery.materialize({ signal: signal() })).diagnostics?.[0]?.code, "forbidden");
	await f.put("a/data.md", "nested");
	execFileSync("git", ["-C", join(f.root, "a"), "init", "-q"]);
	await f.plan(row("UPDATE", "a/data.md"));
	const nested = createChunkPlanComparison({
		root: f.root,
		planPath: f.planPath,
		codebases: [],
		repositories: [
			{ path: ".", status: "available", gitRoot: f.root },
			{ path: "a", status: "available", gitRoot: join(f.root, "a") },
		],
	});
	const d = await nested.discover(signal());
	assert.equal((await d.materialize({ signal: signal() })).tree.entries[0]?.repo, "a");
	await rm(join(f.root, "a/.git"), { recursive: true });
	assert.equal((await d.materialize({ signal: signal() })).diagnostics?.[0]?.code, "unreadable");
});

test("overlong local entry names refuse only that entry", async (t) => {
	const f = await fixture(t);
	const overlong = `${"x".repeat(300)}.md`;
	await f.plan(row("UPDATE", overlong) + row("CREATE", "good.md"));
	const d = await f.source().discover(signal());
	const result = await d.materialize({ signal: signal() });
	assert.deepEqual(
		result.tree.entries.map((entry) => entry.path),
		["good.md"],
	);
	assert.deepEqual(
		result.diagnostics?.map((diagnostic) => [
			"path" in diagnostic ? diagnostic.path : diagnostic.entry,
			diagnostic.code,
		]),
		[[overlong, "unreadable"]],
	);
	const unavailable = await d.fileDiff({ path: overlong, context: 3, signal: signal() });
	assert.equal(unavailable.kind, "unavailable");
	assert.ok(!("statistics" in unavailable));
	assert.equal((await d.fileDiff({ path: "good.md", context: 3, signal: signal() })).kind, "text");
});

test("unsafe destinations are analysis-only row diagnostics and never shadow literal paths", async (t) => {
	const f = await fixture(t);
	const literal = "[outside workspace]";
	const generatedLiteral = "[outside workspace: entry 2]";
	await f.plan(
		row("CREATE", "good.md") +
			row("UPDATE", "/outside/one.md") +
			row("DELETE", "/outside/one.md") +
			row("CREATE", "C:/outside/three.md") +
			row("CREATE", literal) +
			row("CREATE", generatedLiteral),
	);
	const d = await f.source().discover(signal());
	const result = await d.materialize({ signal: signal() });
	assert.deepEqual(
		result.tree.entries.map((entry) => entry.path),
		["good.md", literal, generatedLiteral],
	);
	assert.equal(result.diagnostics?.length, 3);
	assert.deepEqual(
		result.diagnostics,
		(["UPDATE", "DELETE", "CREATE"] as const).map((action, index) => ({
			entry: index + 2,
			action,
			code: "forbidden",
			message: "Destination is outside ordinary workspace paths",
		})),
	);
	assert.equal((await d.fileDiff({ path: generatedLiteral, context: 3, signal: signal() })).kind, "text");
	assert.equal(
		(await d.fileDiff({ path: "[outside workspace: entry 3]", context: 3, signal: signal() })).kind,
		"not_changed",
	);
	assert.equal((await d.fileDiff({ path: "/outside/one.md", context: 3, signal: signal() })).kind, "not_changed");
});

test("decoded absolute and drive link destinations cannot become plan-relative files", async (t) => {
	const f = await fixture(t);
	for (const destination of ["%2Foutside.md", "%43%3A%2Foutside.md", "%68ttps%3A%2F%2Fexample.com%2Fa.md"]) {
		await f.plan(`- CREATE [invalid](${destination})\n  - notes\n`);
		await assert.rejects(f.source().discover(signal()), InvalidComparisonSelectionError);
	}
	await f.plan("- CREATE [literal](<../../literal%23%3F.md>)\n  - notes\n");
	const result = await (await f.source().discover(signal())).materialize({ signal: signal() });
	assert.equal(result.tree.entries[0]?.path, "literal#?.md");
});
