import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { type ChunkPlanIssueContext, createChunkPlans } from "../index.ts";

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-plans-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q", root]);
	const issue = "plans/30476-Issue";
	async function put(path: string) {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), "malformed plan\0never parsed");
	}
	const repositories = [{ path: ".", status: "available" as const, gitRoot: root }];
	const context: ChunkPlanIssueContext = {
		status: "selected",
		issue: { id: "30476", forgeDirectory: issue },
		stale: false,
	};
	return { root, issue, put, repositories, context, signal: new AbortController().signal };
}
test("catalog lists immediate ordinary plans numerically with exact-path ties, never mtime or content", async (t) => {
	const f = await fixture(t);
	for (const chunk of [
		"02-Second",
		"09-Ninth",
		"10-Zulu",
		"10-Alpha",
		"9007199254740993-Large",
		"9007199254740992-Smaller",
	])
		await f.put(`${f.issue}/${chunk}/ChunkPlan.md`);
	await f.put(`${f.issue}/unconventional/ChunkPlan.md`);
	await f.put(`${f.issue}/03-Third/nested/ChunkPlan.md`);
	await f.put("plans/99-Other/99-Other/ChunkPlan.md");
	const catalog = createChunkPlans(f);
	const before = execFileSync("git", ["-C", f.root, "status", "--porcelain=v1"]);
	const result = await catalog.list(f.context, f.signal);
	assert.equal(result.status, "available");
	assert.deepEqual(
		result.entries.map((e) => e.chunkNumber),
		["9007199254740993", "9007199254740992", "10", "10", "09", "02"],
	);
	assert.equal(result.entries[2]?.name, "Alpha");
	await utimes(join(f.root, f.issue, "02-Second/ChunkPlan.md"), new Date(), new Date(2100, 1, 1));
	assert.equal((await catalog.list(f.context, f.signal)).defaultPlanPath, result.defaultPlanPath);
	assert.deepEqual(execFileSync("git", ["-C", f.root, "status", "--porcelain=v1"]), before);
	assert.equal(await readFile(join(f.root, f.issue, "02-Second/ChunkPlan.md"), "utf8"), "malformed plan\0never parsed");
});
test("scope refuses unsafe issue selection and omits unsafe chunk and plan candidates", async (t) => {
	const f = await fixture(t);
	await f.put(`${f.issue}/01-Good/ChunkPlan.md`);
	await f.put("target/ChunkPlan.md");
	await symlink(join(f.root, "target"), join(f.root, f.issue, "99-Link"));
	await mkdir(join(f.root, f.issue, "98-Leaf"));
	await symlink(join(f.root, "target/ChunkPlan.md"), join(f.root, f.issue, "98-Leaf/ChunkPlan.md"));
	await f.put(`${f.issue}/97-Clone/ChunkPlan.md`);
	execFileSync("git", ["init", "-q", join(f.root, f.issue, "97-Clone")]);
	const catalog = createChunkPlans(f);
	assert.equal((await catalog.list(f.context, f.signal)).entries.length, 1);
	await symlink(join(f.root, f.issue), join(f.root, "issue-alias"));
	for (const path of ["../outside", "missing", ".git", "issue-alias", `${f.issue}/99-Link`]) {
		const result = await catalog.list({ ...f.context, issue: { id: null, forgeDirectory: path } }, f.signal);
		assert.equal(result.status, "unlistable");
		assert.equal(result.defaultPlanPath, null);
	}
	const excluded = createChunkPlans({ ...f, repositories: [...f.repositories, { path: f.issue, status: "missing" }] });
	assert.equal((await excluded.list(f.context, f.signal)).status, "unlistable");
});
test("absence, unavailable configuration, empty and stale selection retain distinct captured facts", async (t) => {
	const f = await fixture(t);
	await mkdir(join(f.root, f.issue), { recursive: true });
	const catalog = createChunkPlans(f);
	for (const status of ["none", "unavailable"] as const)
		assert.equal((await catalog.list({ status, issue: null, stale: true }, f.signal)).status, status);
	assert.deepEqual(await catalog.list({ ...f.context, stale: true }, f.signal), {
		status: "available",
		issue: f.context.issue,
		stale: true,
		entries: [],
		defaultPlanPath: null,
	});
});
test("cancellation and enumeration ceiling never publish a partial successful default", async (t) => {
	const f = await fixture(t);
	await f.put(`${f.issue}/01-One/ChunkPlan.md`);
	await f.put(`${f.issue}/02-Two/ChunkPlan.md`);
	const catalog = createChunkPlans({ ...f, entryLimit: 1 });
	const result = await catalog.list(f.context, f.signal);
	assert.equal(result.status, "unlistable");
	assert.deepEqual(result.entries, []);
	assert.equal(result.defaultPlanPath, null);
	const controller = new AbortController();
	controller.abort(new Error("cancel"));
	await assert.rejects(catalog.list(f.context, controller.signal), /cancel/u);
});

test("one-character nested participant wins over parent-first dot declaration", async (t) => {
	const f = await fixture(t);
	const nested = join(f.root, "a");
	execFileSync("git", ["init", "-q", nested]);
	const issue = `a/${f.issue}`;
	const planPath = `${issue}/10-Nested/ChunkPlan.md`;
	await f.put(planPath);
	const catalog = createChunkPlans({
		...f,
		repositories: [...f.repositories, { path: "a", status: "available", gitRoot: nested }],
	});
	const result = await catalog.list({ ...f.context, issue: { id: "30476", forgeDirectory: issue } }, f.signal);
	assert.equal(result.status, "available");
	assert.equal(result.defaultPlanPath, planPath);
	assert.deepEqual(
		result.entries.map((entry) => entry.planPath),
		[planPath],
	);
});

test("unsupported literal backslash scopes are unlistable and candidates cannot replace a usable default", async (t) => {
	const f = await fixture(t);
	const goodPlan = `${f.issue}/02-Good/ChunkPlan.md`;
	await f.put(goodPlan);
	await f.put(`${f.issue}/99-Bad\\Name/ChunkPlan.md`);
	const badIssue = "plans/30476-Bad\\Issue";
	await f.put(`${badIssue}/99-Plan/ChunkPlan.md`);
	const catalog = createChunkPlans(f);
	const good = await catalog.list(f.context, f.signal);
	assert.equal(good.status, "available");
	assert.equal(good.defaultPlanPath, goodPlan);
	assert.deepEqual(
		good.entries.map((entry) => entry.planPath),
		[goodPlan],
	);
	const bad = await catalog.list({ ...f.context, issue: { id: "30476", forgeDirectory: badIssue } }, f.signal);
	assert.equal(bad.status, "unlistable");
	assert.equal(bad.defaultPlanPath, null);
	assert.deepEqual(bad.entries, []);
});
