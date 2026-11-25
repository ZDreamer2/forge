import assert from "node:assert/strict";
import { test } from "node:test";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import { createCurrentIssueRoutes } from "../index.ts";

test("current issue maps selected, absent and unavailable context without leaking private metadata", async () => {
	const snapshots: CurrentIssueContext[] = [
		{ status: "selected", issue: { id: "42", forgeDirectory: "plans/42-Issue" }, stale: false },
		{ status: "selected", issue: { id: null, forgeDirectory: "/external/unknown" }, stale: true },
		{ status: "none", issue: null, stale: false },
		{ status: "unavailable", issue: null, stale: true },
	];
	for (const snapshot of snapshots) {
		const routes = createCurrentIssueRoutes({
			inspectCurrentIssue: () => ({ ...snapshot, secret: "private" }),
		});
		const response = await routes.request("/issues/current");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), snapshot);
		const head = await routes.request("/issues/current", { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(await head.text(), "");
	}
});

test("current issue rejects queries and unsupported methods before inspection", async () => {
	let reads = 0;
	const routes = createCurrentIssueRoutes({
		inspectCurrentIssue: () => {
			reads++;
			return { status: "none", issue: null, stale: false };
		},
	});
	assert.equal((await routes.request("/issues/current?path=secret")).status, 400);
	for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
		const response = await routes.request("/issues/current", { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "GET, HEAD");
	}
	assert.equal(reads, 0);
});
