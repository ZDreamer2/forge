import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { apiError, createIssueDocumentRoutes } from "../index.ts";

const path = "/issues/current/documents";
test("document requests own one captured read and project only public fields", async () => {
	const signal = new AbortController().signal;
	const issue = { id: "42", forgeDirectory: "plans/42" };
	const captured = { status: "selected", issue, stale: true } as const;
	let captures = 0,
		owned = 0;
	const roadmap = {
		status: "unreadable",
		reason: "too_large",
		path: "plans/42/IssueRoadmap.md",
		limitBytes: 123,
	} as const;
	const spec = { status: "unreadable", reason: "binary", path: "plans/42/IssueSpec.md" } as const;
	const request = new Request("http://localhost" + path);
	const routes = createIssueDocumentRoutes({
		inspectCurrentIssue: () => {
			captures++;
			return captured;
		},
		issueDocumentRequests: {
			run: (work, raw) => {
				assert.equal(raw, request.signal);
				assert.equal(captures, 0);
				return work(signal, (pending) => {
					owned++;
					return pending;
				});
			},
		},
		readIssueDocuments: async (received, context) => {
			assert.equal(received, signal);
			assert.equal(context, captured);
			return {
				status: "available",
				issue: { ...issue, private: true },
				stale: true,
				secret: true,
				documents: { roadmap: { ...roadmap, content: "private" }, spec: { ...spec, limitBytes: 1 }, other: true },
			};
		},
	});
	const response = await routes.request(request);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), { status: "available", issue, stale: true, documents: { roadmap, spec } });
	assert.equal(captures, 1);
	assert.equal(owned, 1);
});
test("only roadmap structure fields cross the wire, recursively and without a partial invalid tree", async () => {
	const issue = { id: "42", forgeDirectory: "plans/42" };
	const selected = { issue, stale: false };
	const spec = { status: "available", path: "plans/42/IssueSpec.md", content: "Spec" } as const;
	const roadmap = { status: "available", path: "plans/42/IssueRoadmap.md", content: "Roadmap" } as const;
	const leaf = { kind: "detail" as const, line: 6, text: "Nested", children: [], private: true };
	const detail = { ...leaf, line: 5, text: "Scope", children: [leaf] };
	const chunk = {
		kind: "chunk" as const,
		line: 4,
		title: "Test",
		number: 2,
		status: "done" as const,
		details: [detail],
		private: true,
	};
	const group = { kind: "group" as const, line: 3, title: "Inner", children: [chunk], private: true };
	const outer = { ...group, line: 1, title: "Outer", children: [{ ...leaf, line: 2 }, group] };
	const valid = { status: "valid" as const, intro: ["Intro"], items: [outer], private: true };
	const diagnostic = { line: 1, message: "Missing title" };
	const invalid = { ...valid, status: "invalid" as const, diagnostics: [{ ...diagnostic, private: true }] };
	for (const structure of [valid, invalid]) {
		const routes = createIssueDocumentRoutes({
			inspectCurrentIssue: () => ({ status: "selected", ...selected }),
			issueDocumentRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
			readIssueDocuments: async () => ({
				status: "available",
				...selected,
				documents: { roadmap: { ...roadmap, structure, private: true }, spec: { ...spec, structure } },
			}),
		});
		const response = await routes.request(path);
		const expected =
			structure === valid
				? JSON.parse(JSON.stringify(valid, (key, value) => (key === "private" ? undefined : value)))
				: { status: "invalid", diagnostics: [diagnostic] };
		assert.deepEqual(await response.json(), {
			status: "available",
			...selected,
			documents: { roadmap: { ...roadmap, structure: expected }, spec },
		});
	}
});

test("invalid document requests short-circuit capture and failures stay private", async () => {
	let captures = 0,
		reads = 0;
	const app = new Hono();
	app.onError((_error, context) => context.json(apiError("internal_error"), 500));
	app.route(
		"/",
		createIssueDocumentRoutes({
			inspectCurrentIssue: () => {
				captures++;
				return { status: "none", issue: null, stale: false };
			},
			issueDocumentRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
			readIssueDocuments: async () => {
				reads++;
				throw new Error("private path");
			},
		}),
	);
	const invalid = await app.request(path + "?file");
	assert.equal(invalid.status, 400);
	assert.deepEqual(await invalid.json(), apiError("invalid_request"));
	const head = await app.request(path + "?x=1", { method: "HEAD" });
	assert.equal(head.status, 400);
	assert.equal(await head.text(), "");
	for (const method of ["POST", "PUT", "OPTIONS", "DELETE"]) {
		const response = await app.request(path, { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "GET, HEAD");
	}
	assert.equal(captures, 0);
	assert.equal(reads, 0);
	const failure = await app.request(path);
	assert.equal(failure.status, 500);
	assert.deepEqual(await failure.json(), apiError("internal_error"));
	assert.equal(reads, 1);
});
