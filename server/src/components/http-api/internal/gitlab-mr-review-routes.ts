import { Hono } from "hono";
import type { GitLabMrReviewResult } from "../../api-contract/index.ts";
import type {
	GitLabMrReviewComment,
	GitLabMrReviewInput,
	GitLabMrReviewResult as ReviewResult,
} from "../../gitlab-mr-review/index.ts";
import { readJsonBody } from "./json-body.ts";
import { apiError } from "./wire.ts";

export type GitLabMrReviewRouteDeps = {
	submitGitLabMrReview: (
		input: GitLabMrReviewInput,
		signal: AbortSignal,
	) => Promise<ReviewResult | { status: "invalid_input" }>;
};

function hasOnlyKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).every((key) => keys.includes(key))
	);
}

function isComment(value: unknown): value is GitLabMrReviewComment {
	return (
		hasOnlyKeys(value, ["path", "oldPath", "side", "line", "oldLine", "newLine", "quote", "text", "versionId"]) &&
		typeof value.path === "string" &&
		(value.oldPath === undefined || typeof value.oldPath === "string") &&
		(value.side === "base" || value.side === "current") &&
		typeof value.line === "number" &&
		(value.oldLine === undefined || typeof value.oldLine === "number") &&
		(value.newLine === undefined || typeof value.newLine === "number") &&
		typeof value.quote === "string" &&
		typeof value.text === "string" &&
		typeof value.versionId === "number"
	);
}

function parseReviewBody(body: string): GitLabMrReviewInput | undefined {
	const parsed: unknown = JSON.parse(body);
	if (!hasOnlyKeys(parsed, ["repository", "iid", "versionId", "action", "overallComment", "comments"])) return;
	const { repository, iid, versionId, action, overallComment, comments } = parsed;
	if (
		typeof repository !== "string" ||
		typeof iid !== "number" ||
		typeof versionId !== "number" ||
		(action !== "comment" && action !== "draft" && action !== "approve") ||
		(overallComment !== undefined && typeof overallComment !== "string") ||
		!Array.isArray(comments) ||
		!comments.every(isComment)
	)
		return;
	return { repository, iid, versionId, action, ...(overallComment !== undefined && { overallComment }), comments };
}

function projectReview(result: ReviewResult): GitLabMrReviewResult {
	const { status } = result;
	if (status === "rejected") return { status, reason: result.reason, diagnostic: result.diagnostic };
	if (status === "uncertain") return { status, diagnostic: result.diagnostic };
	const { publishedInlineCount, fallbackCount, actionStatus, diagnostic } = result;
	return { status, publishedInlineCount, fallbackCount, actionStatus, ...(diagnostic !== undefined && { diagnostic }) };
}

export function createGitLabMrReviewRoutes(deps: GitLabMrReviewRouteDeps) {
	const routes = new Hono();
	routes.all("/changes/gitlab-mr/review", async (context) => {
		context.header("Cache-Control", "no-store");
		if (context.req.method !== "POST") {
			context.header("Allow", "POST");
			return context.json(apiError("method_not_allowed"), 405);
		}
		if (new URL(context.req.url).searchParams.size) return context.json(apiError("invalid_request"), 400);
		const input = await readJsonBody(context.req.raw, 1024 * 1024, parseReviewBody);
		if (!input) return context.json(apiError("invalid_request"), 400);
		const result = await deps.submitGitLabMrReview(input, context.req.raw.signal);
		if (result.status === "invalid_input") return context.json(apiError("invalid_request"), 400);
		return context.json(projectReview(result));
	});
	return routes;
}
