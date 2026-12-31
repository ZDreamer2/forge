export interface GitLabMrReviewComment {
	readonly path: string;
	readonly oldPath?: string;
	readonly side: "base" | "current";
	readonly line: number;
	readonly oldLine?: number;
	readonly newLine?: number;
	readonly quote: string;
	readonly text: string;
	readonly versionId: number;
}

export interface GitLabMrReviewInput {
	readonly repository: string;
	readonly iid: number;
	readonly versionId: number;
	readonly action: "comment" | "draft" | "approve";
	readonly overallComment?: string;
	readonly comments: readonly GitLabMrReviewComment[];
}

const diagnostics = {
	not_configured: "Configure a GitLab origin and token with api scope to submit reviews.",
	repository_unavailable: "The repository or its approved GitLab origin is unavailable.",
	submission_in_progress: "Another review is being submitted to this merge request.",
	existing_draft_notes: "Publish or discard your pending draft notes in GitLab before submitting this review.",
	stale_version: "The merge request has changed. Review the latest version before approving.",
	mr_not_open: "The merge request is not open.",
	unauthorized: "Check GitLab permissions and the token’s api scope.",
	refused: "GitLab refused the review request.",
	gitlab_unavailable: "Could not verify the merge request with GitLab.",
};

export type GitLabMrReviewRejectionReason = keyof typeof diagnostics;
export type GitLabMrReviewActionStatus = "none" | "applied" | "already_draft" | "failed" | "uncertain";
export type GitLabMrReviewResult =
	| { readonly status: "rejected"; readonly reason: GitLabMrReviewRejectionReason; readonly diagnostic: string }
	| { readonly status: "uncertain"; readonly diagnostic: string }
	| {
			readonly status: "submitted";
			readonly publishedInlineCount: number;
			readonly fallbackCount: number;
			readonly actionStatus: GitLabMrReviewActionStatus;
			readonly diagnostic?: string;
	  };

export function rejected(reason: GitLabMrReviewRejectionReason, diagnostic = diagnostics[reason]) {
	return { status: "rejected", reason, diagnostic } as const;
}
