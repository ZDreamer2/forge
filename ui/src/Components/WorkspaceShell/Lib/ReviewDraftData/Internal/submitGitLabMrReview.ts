import type {
	GitLabMrReviewActionStatus,
	GitLabMrReviewInput,
	GitLabMrReviewRejectionReason,
	GitLabMrReviewResult,
} from "@forge/api-contract";
import { nonblank, record } from "./draftCore";

const rejectionReasons = new Set<string>([
	"not_configured",
	"repository_unavailable",
	"submission_in_progress",
	"existing_draft_notes",
	"stale_version",
	"mr_not_open",
	"unauthorized",
	"refused",
	"gitlab_unavailable",
] satisfies GitLabMrReviewRejectionReason[]);

function isReason(value: unknown): value is GitLabMrReviewRejectionReason {
	return typeof value === "string" && rejectionReasons.has(value);
}

function isActionStatus(action: GitLabMrReviewInput["action"], value: unknown): value is GitLabMrReviewActionStatus {
	if (action === "comment") return value === "none";
	return (
		value === "applied" ||
		value === "failed" ||
		value === "uncertain" ||
		(action === "draft" && value === "already_draft")
	);
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export const uncertainReview = {
	status: "uncertain",
	diagnostic: "Review delivery is uncertain. Check the MR and pending drafts in GitLab before retrying.",
} as const;

export async function submitGitLabMrReview(input: GitLabMrReviewInput): Promise<GitLabMrReviewResult> {
	// Publishing isn't atomic. Never abort on navigation or replay a POST with an unknown outcome.
	try {
		const response = await fetch(new URL("/api/changes/gitlab-mr/review", window.location.href), {
			method: "POST",
			redirect: "error",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		});
		if ([400, 403, 404, 405].includes(response.status)) {
			return { status: "rejected", reason: "refused", diagnostic: `Review refused (HTTP ${response.status}).` };
		}
		if (response.status !== 200) return uncertainReview;
		const body: unknown = await response.json();
		if (!record(body)) return uncertainReview;
		const { status, diagnostic, reason, actionStatus, publishedInlineCount, fallbackCount } = body;
		if (status === "submitted") {
			if (
				!isActionStatus(input.action, actionStatus) ||
				!isCount(publishedInlineCount) ||
				!isCount(fallbackCount) ||
				publishedInlineCount + fallbackCount !== input.comments.length ||
				(diagnostic !== undefined && !nonblank(diagnostic))
			)
				return uncertainReview;
			return {
				status,
				actionStatus,
				publishedInlineCount,
				fallbackCount,
				...(diagnostic !== undefined && { diagnostic }),
			};
		}
		if (!nonblank(diagnostic)) return uncertainReview;
		if (status === "rejected" && isReason(reason)) return { status, reason, diagnostic };
		if (status === "uncertain") return { status, diagnostic };
		return uncertainReview;
	} catch {
		return uncertainReview;
	}
}
