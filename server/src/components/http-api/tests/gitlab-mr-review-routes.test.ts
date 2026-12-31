import assert from "node:assert/strict";
import { test } from "node:test";
import { apiError, createGitLabMrReviewRoutes } from "../index.ts";

const path = "/changes/gitlab-mr/review";
const comment = { path: "app/a.ts", side: "current", line: 9, quote: "", text: " Привет 🌍 ", versionId: 7 };
const input = {
	repository: "app",
	iid: 42,
	versionId: 8,
	action: "approve",
	overallComment: "Looks good",
	comments: [comment, { ...comment, oldPath: "app/b.ts", side: "base", oldLine: 9, newLine: 11, versionId: 8 }],
};
const post = {
	method: "POST",
	headers: { "content-type": "application/json; charset=utf-8" },
	body: JSON.stringify(input),
};
const maxBody = post.body + " ".repeat(1024 * 1024 - Buffer.byteLength(post.body));

test("review forwards the exact 1 MiB UTF-8 input and caller signal, projecting only public outcome fields", async () => {
	for (const expected of [
		{ status: "submitted", publishedInlineCount: 1, fallbackCount: 1, actionStatus: "applied" },
		{ status: "submitted", publishedInlineCount: 0, fallbackCount: 2, actionStatus: "failed", diagnostic: "Stale" },
		{ status: "rejected", reason: "existing_draft_notes", diagnostic: "Publish pending notes first" },
		{ status: "uncertain", diagnostic: "Check GitLab" },
	] as const) {
		const request = new Request(`http://localhost${path}`, { ...post, body: maxBody });
		const calls: { body: unknown; signal: AbortSignal }[] = [];
		const routes = createGitLabMrReviewRoutes({
			submitGitLabMrReview: async (body, signal) => {
				calls.push({ body, signal });
				return { ...expected, draftIds: [17], token: "secret", projectPath: "private/project" };
			},
		});
		const response = await routes.request(request);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.signal, request.signal);
		assert.deepEqual(calls[0]?.body, input);
		assert.deepEqual(await response.json(), expected);
	}
});

test("review accepts action-only requests without optional fields", async () => {
	const draft = { repository: ".", iid: 42, versionId: 8, action: "draft", comments: [] };
	const routes = createGitLabMrReviewRoutes({
		submitGitLabMrReview: async (body) => {
			assert.deepEqual(body, draft);
			return { status: "submitted", publishedInlineCount: 0, fallbackCount: 0, actionStatus: "already_draft" };
		},
	});
	assert.equal((await routes.request(path, { ...post, body: JSON.stringify(draft) })).status, 200);
});

test("review rejects unsupported methods and malformed requests before submission", async () => {
	const routes = createGitLabMrReviewRoutes({ submitGitLabMrReview: async () => assert.fail("Unexpected submission") });
	for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
		const response = await routes.request(path, { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "POST");
		assert.equal(response.headers.get("cache-control"), "no-store");
		if (method === "HEAD") assert.equal(await response.text(), "");
		else assert.deepEqual(await response.json(), apiError("method_not_allowed"));
	}
	const malformedUtf8 = Buffer.from(post.body);
	malformedUtf8[malformedUtf8.indexOf("Привет")] = 0xff;
	const invalid = [
		"",
		"{",
		"null",
		"[]",
		"{}",
		malformedUtf8,
		`${maxBody} `,
		...[
			{ projectPath: "other/project" },
			{ url: "https://example.test" },
			{ repository: null },
			{ iid: "42" },
			{ versionId: undefined },
			{ action: "merge" },
			{ overallComment: false },
			{ comments: {} },
			{ comments: [null] },
		].map((fields) => JSON.stringify({ ...input, ...fields })),
		...[
			{ projectPath: "other/project" },
			{ path: undefined },
			{ oldPath: null },
			{ side: "head" },
			{ line: "9" },
			{ oldLine: false },
			{ newLine: null },
			{ quote: undefined },
			{ text: [] },
			{ versionId: "7" },
		].map((fields) => JSON.stringify({ ...input, comments: [comment, { ...comment, ...fields }] })),
	];
	for (const request of [
		routes.request(`${path}?force`, post),
		routes.request(path, { ...post, headers: {} }),
		routes.request(path, { ...post, headers: { "content-type": "text/plain" } }),
		...invalid.map((body) => routes.request(path, { ...post, body })),
	]) {
		const response = await request;
		assert.equal(response.status, 400);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError("invalid_request"));
	}
});

test("review maps semantic failures to 400 and delegates unexpected failures to the shared boundary", async () => {
	const failure = new Error("Private GitLab details");
	let calls = 0;
	const routes = createGitLabMrReviewRoutes({
		submitGitLabMrReview: async () => {
			if (++calls === 1) return { status: "invalid_input" };
			throw failure;
		},
	});
	routes.onError((error, context) => {
		assert.equal(error, failure);
		return context.json(apiError("internal_error"), 500);
	});
	for (const [status, code] of [
		[400, "invalid_request"],
		[500, "internal_error"],
	] as const) {
		const response = await routes.request(path, post);
		assert.equal(response.status, status);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError(code));
	}
	assert.equal(calls, 2);
});
