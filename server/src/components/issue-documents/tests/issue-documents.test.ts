import assert from "node:assert/strict";
import fs, { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createIssueDocuments } from "../index.ts";

async function fixture(t: TestContext) {
	const outer = await mkdtemp(join(tmpdir(), "forge-docs-"));
	t.after(() => rm(outer, { recursive: true, force: true }));
	const root = join(outer, "workspace");
	await mkdir(root);
	await mkdir(join(outer, ".git"));
	const repositories = [{ path: ".", gitRoot: outer, status: "available" as const }];
	const signal = new AbortController().signal;
	const reader = createIssueDocuments({ root, repositories });
	const selected = (forgeDirectory = ".") => ({
		status: "selected" as const,
		issue: { id: null, forgeDirectory },
		stale: true,
	});
	return {
		root,
		repositories,
		signal,
		reader,
		selected,
		roadmap: join(root, "IssueRoadmap.md"),
		spec: join(root, "IssueSpec.md"),
	};
}

test("accepted scope includes workspace root, outer checkout and declared nested issues outside chooser", async (t) => {
	const f = await fixture(t);
	for (const status of ["none", "unavailable"] as const) {
		const context = { status, issue: null, stale: true };
		assert.deepEqual(await f.reader.read(context, f.signal), { ...context, documents: null });
	}
	const content = "\uFEFF# Тест\r\nend";
	await writeFile(f.spec, content);
	assert.deepEqual(await f.reader.read(f.selected(), f.signal), {
		...f.selected(),
		status: "available",
		documents: {
			roadmap: { status: "missing", path: "IssueRoadmap.md" },
			spec: { status: "available", path: "IssueSpec.md", content },
		},
	});
	const nested = join(f.root, "a");
	await mkdir(join(nested, ".git"), { recursive: true });
	await mkdir(join(nested, "docs"));
	await writeFile(join(nested, "docs/IssueSpec.md"), "");
	await mkdir(join(f.root, "ordinary/docs"), { recursive: true });
	await symlink(join(f.root, "ordinary"), join(f.root, "alias"));
	for (const path of [
		"",
		"./ordinary",
		"a/../ordinary",
		"./",
		"a/..",
		f.root,
		".git",
		"absent",
		"IssueSpec.md",
		"alias/docs",
		"a/docs",
	]) {
		assert.deepEqual(
			await f.reader.read(f.selected(path), f.signal),
			{ ...f.selected(path), status: "unlistable", documents: null },
			path,
		);
	}
	const declared = createIssueDocuments({
		...f,
		repositories: [...f.repositories, { path: "a", gitRoot: nested, status: "available" }],
	});
	assert.equal((await declared.read(f.selected("a"), f.signal)).status, "available");
	assert.deepEqual((await declared.read(f.selected("a/docs"), f.signal)).documents?.spec, {
		status: "available",
		path: "a/docs/IssueSpec.md",
		content: "",
	});
});

test("one refused leaf preserves its sibling and only ordinary absence means missing", async (t) => {
	const f = await fixture(t);
	await writeFile(f.spec, "ok");
	async function check(reason: string, reader = f.reader) {
		const result = await reader.read(f.selected(), f.signal);
		assert.deepEqual(result.documents, {
			roadmap: {
				status: "unreadable",
				path: "IssueRoadmap.md",
				reason,
				...(reason === "too_large" ? { limitBytes: 1048576 } : {}),
			},
			spec: { status: "available", path: "IssueSpec.md", content: "ok" },
		});
	}
	const path = "IssueRoadmap.md";
	await check("unsafe", createIssueDocuments({ ...f, repositories: [...f.repositories, { path, status: "missing" }] }));
	await check(
		"unsafe",
		createIssueDocuments({
			...f,
			repositories: [...f.repositories, { path, status: "available", gitRoot: f.roadmap }],
		}),
	);
	for (const target of ["absent", f.spec]) {
		await symlink(target, f.roadmap);
		await check("unsafe");
		await rm(f.roadmap);
	}
	await mkdir(f.roadmap, { mode: 0 });
	try {
		await check("not_regular");
	} finally {
		await chmod(f.roadmap, 0o700);
	}
	await mkdir(join(f.roadmap, ".git"));
	await check("unsafe");
	await rm(f.roadmap, { recursive: true });
	await writeFile(f.roadmap, Buffer.from([255]));
	await check("encoding");
	await writeFile(f.roadmap, Buffer.from([255, 0]));
	await check("binary");
	const bytes = Buffer.alloc(1048577, 255);
	bytes[0] = 0;
	await writeFile(f.roadmap, bytes);
	await check("too_large");
	const original = "\uFEFF# Roadmap\r\n\r\n- Chunk 3: First\r\n";
	await writeFile(f.roadmap, original);
	assert.deepEqual((await f.reader.read(f.selected(), f.signal)).documents, {
		roadmap: {
			status: "available",
			path,
			content: original,
			structure: {
				status: "valid",
				intro: [],
				items: [{ kind: "chunk", number: 3, status: "planned", title: "First", line: 3, details: [] }],
			},
		},
		spec: { status: "available", path: "IssueSpec.md", content: "ok" },
	});
	const content = "a".repeat(1048576);
	await writeFile(f.roadmap, content);
	assert.deepEqual((await f.reader.read(f.selected(), f.signal)).documents?.roadmap, {
		status: "available",
		path,
		content,
		structure: { status: "invalid", diagnostics: [{ line: 1, message: "Add at least one '- Chunk N: title' item." }] },
	});
	if (process.getuid?.() !== 0) {
		await chmod(f.roadmap, 0);
		await check("unreadable");
		await chmod(f.root, 0);
		try {
			assert.equal((await f.reader.read(f.selected(), f.signal)).status, "unlistable");
		} finally {
			await chmod(f.root, 0o700);
		}
	}
});

test("cancellation and operational failures reject the whole read", async (t) => {
	const f = await fixture(t);
	await assert.rejects(f.reader.read(f.selected(), AbortSignal.abort(new Error("cancel"))), /cancel/u);
	await writeFile(f.spec, "ok");
	const failure = Object.assign(new Error("disk failure"), { code: "EIO" });
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	t.mock.method(fs, "open", async () => {
		throw failure;
	});
	syncBuiltinESMExports();
	await assert.rejects(f.reader.read(f.selected(), f.signal), failure);
});
