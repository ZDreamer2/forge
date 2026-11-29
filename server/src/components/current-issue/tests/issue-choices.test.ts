import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createIssueChoices } from "../index.ts";

async function fixture(t: TestContext) {
	const temporary = await mkdtemp(join(tmpdir(), "forge-issue-choices-"));
	t.after(() => rm(temporary, { recursive: true, force: true }));
	const root = await realpath(temporary);
	const signal = new AbortController().signal;
	return { root, signal, deps: { root, developer: "Dev" } };
}

test("choices enumerate exact immediate ordinary directories and verify each selection live", async (t) => {
	const { root, signal, deps } = await fixture(t);
	const scope = "plans/Dev";
	const paths = [
		`${scope}/42-Alpha`,
		`${scope}/42-Beta`,
		`${scope}/legacy fixtures`,
		`${scope}/support %2F`,
		`${scope}/�`,
	];
	for (const path of [...paths.toReversed(), `${paths[0]}/child`, "plans/Other/42-Alpha", `${scope}/.GiT`]) {
		await mkdir(join(root, path), { recursive: true });
	}
	await writeFile(join(root, scope, "ordinary-file"), "not a directory");
	await symlink(join(root, scope, "42-Alpha"), join(root, scope, "alias"), "dir");
	await mkdir(Buffer.concat([Buffer.from(`${join(root, scope)}/`), Buffer.of(0xff)]));
	const choices = createIssueChoices(deps);
	assert.deepEqual(await choices.list(signal), {
		status: "available",
		plansDirectory: scope,
		entries: paths.map((forgeDirectory) => ({ forgeDirectory })),
	});
	for (const accepted of paths) assert.equal(await choices.canSelect(accepted, signal), true);
	for (const rejected of [
		scope,
		`${scope}/42-Alpha/child`,
		`${scope}/ordinary-file`,
		`${scope}/alias`,
		`${scope}/absent`,
		`${scope}/\ud800`,
		`${scope}/42-Alpha/`,
		`${scope}/.GiT`,
		`${scope}/./42-Alpha`,
		`${scope}/../Dev/42-Alpha`,
		`${scope}//42-Alpha`,
		`/${scope}/42-Alpha`,
		`${scope}\\42-Alpha`,
		"plans/Other/42-Alpha",
		"plans/Dev-extra/42-Alpha",
	]) {
		assert.equal(await choices.canSelect(rejected, signal), false, rejected);
	}
	await rm(join(root, scope, "42-Beta"), { recursive: true });
	await symlink(join(root, "plans/Other/42-Alpha"), join(root, scope, "42-Beta"), "dir");
	assert.equal(await choices.canSelect(`${scope}/42-Beta`, signal), false);
	assert.equal(await choices.canSelect(`${scope}/newly-created`, signal), false);
	await mkdir(join(root, scope, "newly-created"));
	assert.equal(await choices.canSelect(`${scope}/newly-created`, signal), true);
});

test("choices distinguish empty, unconfigured, missing and oversized scopes without partial rows", async (t) => {
	const { root, signal, deps } = await fixture(t);
	const unavailable = { status: "unavailable", plansDirectory: "plans/Dev", entries: [] };
	const choices = createIssueChoices({ ...deps, entryLimit: 1 });
	assert.deepEqual(await createIssueChoices({ root, developer: undefined }).list(signal), {
		...unavailable,
		plansDirectory: null,
	});
	assert.deepEqual(await choices.list(signal), unavailable);
	await mkdir(join(root, "plans/Dev"), { recursive: true });
	assert.deepEqual(await choices.list(signal), { ...unavailable, status: "available" });
	await mkdir(join(root, "plans/Dev/only-directory"));
	assert.deepEqual(await choices.list(signal), {
		...unavailable,
		status: "available",
		entries: [{ forgeDirectory: "plans/Dev/only-directory" }],
	});
	await writeFile(join(root, "plans/Dev/counts-toward-bound"), "");
	assert.deepEqual(await choices.list(signal), unavailable);
});

test("choices refuse symlinked developer and plans ancestors and propagate cancellation", async (t) => {
	const { root, signal, deps } = await fixture(t);
	await mkdir(join(root, "external/Dev/Child"), { recursive: true });
	await mkdir(join(root, "plans"));
	await symlink(join(root, "external/Dev"), join(root, "plans/Dev"), "dir");
	const choices = createIssueChoices(deps);
	for (const ancestor of ["Dev", "plans"]) {
		assert.deepEqual(await choices.list(signal), { status: "unavailable", plansDirectory: "plans/Dev", entries: [] });
		assert.equal(await choices.canSelect("plans/Dev/Child", signal), false);
		if (ancestor === "Dev") {
			await rm(join(root, "plans"), { recursive: true });
			await symlink(join(root, "external"), join(root, "plans"), "dir");
		}
	}
	const reason = new Error("cancelled");
	const cancelled = AbortSignal.abort(reason);
	await assert.rejects(choices.list(cancelled), reason);
	await assert.rejects(choices.canSelect("plans/Dev/Child", cancelled), reason);
});
