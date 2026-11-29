import assert from "node:assert/strict";
import { test } from "node:test";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import { type CurrentIssueRouteDeps, createCurrentIssueRoutes } from "../index.ts";

function fixture(overrides: Partial<CurrentIssueRouteDeps>) {
	return createCurrentIssueRoutes({
		inspectCurrentIssue: () => assert.fail("Unexpected current issue read"),
		listIssueChoices: async () => assert.fail("Unexpected issue choices read"),
		selectCurrentIssue: async () => assert.fail("Unexpected current issue write"),
		...overrides,
	});
}

test("current issue maps selected, absent and unavailable context without leaking private metadata", async () => {
	const snapshots: CurrentIssueContext[] = [
		{ status: "selected", issue: { id: "42", forgeDirectory: "plans/42-Issue" }, stale: false },
		{ status: "selected", issue: { id: null, forgeDirectory: "/external/unknown" }, stale: true },
		{ status: "none", issue: null, stale: false },
		{ status: "unavailable", issue: null, stale: true },
	];
	for (const snapshot of snapshots) {
		const routes = fixture({ inspectCurrentIssue: () => ({ ...snapshot, secret: "private" }) });
		const response = await routes.request("/issues/current");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), snapshot);
		const head = await routes.request("/issues/current", { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(await head.text(), "");
	}
});

test("current issue and choices reject queries and unsupported methods before inspection or selection", async () => {
	const routes = fixture({});
	for (const [path, allow] of [
		["/issues/current", "GET, HEAD, PUT"],
		["/issues/choices", "GET, HEAD"],
	] as const) {
		for (const method of ["GET", "HEAD"]) {
			const response = await routes.request(`${path}?path=secret`, { method });
			assert.equal(response.status, 400);
		}
		for (const method of ["POST", "DELETE", "OPTIONS"]) {
			const response = await routes.request(path, { method });
			assert.equal(response.status, 405);
			assert.equal(response.headers.get("allow"), allow);
			assert.equal(response.headers.get("cache-control"), "no-store");
		}
	}
	assert.equal((await routes.request("/issues/choices", { method: "PUT" })).status, 405);
});

test("issue choices expose only the scoped paths and retain HEAD semantics", async () => {
	const forgeDirectory = "plans/Dev/42-Issue";
	const entries = [{ forgeDirectory, privatePath: "/server" }];
	const routes = fixture({
		listIssueChoices: async () => ({ status: "available", plansDirectory: "plans/Dev", entries }),
	});
	const result = await routes.request("/issues/choices");
	assert.equal(result.status, 200);
	assert.equal(result.headers.get("cache-control"), "no-store");
	assert.deepEqual(await result.json(), {
		status: "available",
		plansDirectory: "plans/Dev",
		entries: [{ forgeDirectory }],
	});
	const head = await routes.request("/issues/choices", { method: "HEAD" });
	assert.equal(head.status, 200);
	assert.equal(head.headers.get("cache-control"), "no-store");
	assert.equal(await head.text(), "");
});

test("selection only admits a bounded JSON object with exactly one string directory", async () => {
	const routes = fixture({});
	const headers = { "content-type": "application/json" };
	for (const body of [
		undefined,
		"null",
		"[]",
		"{}",
		"42",
		'{"forgeDirectory":true}',
		'{"other":"plans/Dev/42-Issue"}',
		'{"forgeDirectory":"plans/Dev/42-Issue","extra":false}',
		'{"forgeDirectory":"plans/Dev/42-Issue","forgeDirectory":"plans/Dev/43-Issue"}',
		'{"forgeDirectory":"plans/Dev/42-Issue"',
		JSON.stringify({ forgeDirectory: `plans/Dev/${"x".repeat(4096)}` }),
		Uint8Array.of(0xff),
	]) {
		const response = await routes.request("/issues/current", { method: "PUT", headers, ...(body ? { body } : {}) });
		assert.equal(response.status, 400);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), { error: { code: "invalid_request", message: "Invalid request" } });
	}
	const body = JSON.stringify({ forgeDirectory: "plans/Dev/42-Issue" });
	assert.equal((await routes.request("/issues/current?force=true", { method: "PUT", headers, body })).status, 400);
	assert.equal((await routes.request("/issues/current", { method: "PUT", body })).status, 400);
});

test("selection maps the exact path acknowledgement and refuses an ineligible selection", async () => {
	const forgeDirectory = "plans/Dev/42-Issue %2F";
	const accepted = { status: "selected" as const, stale: false, issue: { id: "42", forgeDirectory } };
	const routes = fixture({
		selectCurrentIssue: async (input, signal) => {
			assert.equal(signal.aborted, false);
			if (input.forgeDirectory !== forgeDirectory) return null;
			return { ...accepted, secret: "private" };
		},
	});
	const save = (path: string) =>
		routes.request("/issues/current", {
			method: "PUT",
			headers: { "content-type": "application/json; charset=UTF-8" },
			body: JSON.stringify({ forgeDirectory: path }),
		});
	const response = await save(forgeDirectory);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), accepted);
	assert.equal((await save("plans/Other/42-Issue")).status, 400);
});
