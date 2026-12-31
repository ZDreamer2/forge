// @vitest-environment jsdom

import type { GitLabMrReviewInput } from "@forge/api-contract";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it } from "vitest";
import { submitGitLabMrReview } from "../Internal/submitGitLabMrReview";

const suite = createTestSuiteLifecycle();
const endpoint = new URL("/api/changes/gitlab-mr/review", window.location.href).href;
const input: GitLabMrReviewInput = {
	repository: "app",
	iid: 42,
	versionId: 7,
	action: "comment",
	overallComment: "Review ✓",
	comments: [{ path: "app/file.ts", side: "base", line: 3, quote: "", text: "Check this", versionId: 6 }],
};
const draft: GitLabMrReviewInput = { repository: ".", iid: 42, versionId: 7, action: "draft", comments: [] };
const submitted = { status: "submitted", publishedInlineCount: 0, fallbackCount: 1, actionStatus: "none" };
const alreadyDraft = { ...submitted, fallbackCount: 0, actionStatus: "already_draft" };
const rejected = { status: "rejected", reason: "existing_draft_notes", diagnostic: "Publish pending notes first." };

async function postOnce(response: Response, review = input) {
	const posts: unknown[] = [];
	suite.createHttpScenario(
		http.post(endpoint, async ({ request }) => {
			posts.push({
				contentType: request.headers.get("content-type"),
				redirect: request.redirect,
				body: await request.json(),
			});
			return response;
		}),
	);
	const result = await submitGitLabMrReview(review);
	expect(posts).toEqual([{ contentType: "application/json", redirect: "error", body: review }]);
	return result;
}

it.each([
	[input, submitted],
	[draft, alreadyDraft],
	[
		{ ...input, action: "approve" },
		{ ...submitted, actionStatus: "failed", diagnostic: "The MR is closed." },
	],
	[input, rejected],
	[input, { status: "uncertain", diagnostic: "Check GitLab." }],
] as const)("preserves a confirmed review result: %j → %j", async (review, result) => {
	expect(await postOnce(Response.json(result), review)).toEqual(result);
});

it.each([400, 403, 404, 405])("recognizes HTTP %i as a pre-dispatch refusal without JSON", async (status) => {
	expect(await postOnce(new Response("Denied", { status }))).toEqual({
		status: "rejected",
		reason: "refused",
		diagnostic: expect.stringContaining(String(status)),
	});
});

it.each([
	["unknown reason", input, { ...rejected, reason: "unknown" }],
	["blank refusal", input, { ...rejected, diagnostic: " " }],
	["unknown status", input, { status: "ok" }],
	["action on comment", input, { ...submitted, actionStatus: "applied" }],
	["missing draft action", draft, { ...alreadyDraft, actionStatus: "none" }],
	["draft result on approval", { ...draft, action: "approve" }, alreadyDraft],
	["unknown action status", draft, { ...alreadyDraft, actionStatus: "ok" }],
	["one inline for no comments", draft, { ...alreadyDraft, publishedInlineCount: 1 }],
	["negative count", input, { ...submitted, publishedInlineCount: 2, fallbackCount: -1 }],
	["fractional counts", input, { ...submitted, publishedInlineCount: 0.5, fallbackCount: 0.5 }],
	["blank diagnostic", input, { ...submitted, diagnostic: "\n" }],
	["non-string diagnostic", input, { ...submitted, diagnostic: null }],
] as const)("does not confirm malformed results: %s", async (_, review, body) => {
	expect(await postOnce(Response.json(body), review)).toMatchObject({
		status: "uncertain",
		diagnostic: expect.stringContaining("GitLab"),
	});
});

it.each([
	["invalid JSON", () => new Response("{")],
	["other HTTP error", () => Response.json(rejected, { status: 503 })],
	["unexpected success status", () => Response.json(submitted, { status: 201 })],
	["network failure", () => Response.error()],
] as const)("keeps %s uncertain without retrying", async (_, respond) => {
	expect((await postOnce(respond())).status).toBe("uncertain");
});
