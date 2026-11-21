import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveCurrentIssue } from "../index.ts";

test("resolves tracker-neutral IDs and display directories without reading issue contents", () => {
	assert.deepEqual(resolveCurrentIssue("/work", { available: true, directory: undefined, stale: false }), {
		status: "none",
		issue: null,
		stale: false,
	});
	for (const [directory, id, forgeDirectory] of [
		["/work/plans/30476-Example", "30476", "plans/30476-Example"],
		["/work/plans/00123", "00123", "plans/00123"],
		["/work/plans/123abc", null, "plans/123abc"],
		["/work/plans/arbitrary", null, "plans/arbitrary"],
		["/outside/12-Example", "12", "/outside/12-Example"],
		["/work-sibling/13-Example", "13", "/work-sibling/13-Example"],
		["/work", null, "."],
	] as const) {
		assert.deepEqual(resolveCurrentIssue("/work", { available: true, directory, stale: false }), {
			status: "selected",
			issue: { id, forgeDirectory },
			stale: false,
		});
	}
});

test("derives unavailable, retained and recovered context from coherent selection observations", () => {
	assert.deepEqual(resolveCurrentIssue("/work", { available: false, stale: true }), {
		status: "unavailable",
		issue: null,
		stale: true,
	});
	const selection = { available: true as const, directory: "/work/plans/42-Issue", stale: false };
	assert.equal(resolveCurrentIssue("/work", selection).stale, false);
	assert.deepEqual(resolveCurrentIssue("/work", { ...selection, stale: true }), {
		status: "selected",
		issue: { id: "42", forgeDirectory: "plans/42-Issue" },
		stale: true,
	});
	assert.deepEqual(resolveCurrentIssue("/work", { available: true, directory: undefined, stale: false }), {
		status: "none",
		issue: null,
		stale: false,
	});
});
