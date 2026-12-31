import {
	gitLabRequest,
	isFullGitSha,
	isPositiveSafeInteger,
	parseLatestSavedVersion,
} from "../../gitlab-access/index.ts";
import { generalNote, isPositionError } from "./fallback-note.ts";
import { type GitLabMrReviewComment, type GitLabMrReviewInput, type GitLabMrReviewResult, rejected } from "./types.ts";

const uncertain = {
	status: "uncertain",
	diagnostic: "Review delivery is uncertain. Check published comments and pending drafts in GitLab before resending.",
} as const;
const summaryLimit = 512 * 1024;
const oversized = rejected("refused", "The general review note exceeds 512 KiB. Shorten it before submitting.");

type Reply = Awaited<ReturnType<typeof gitLabRequest>>;
type Request = (path: string, method?: "GET" | "POST" | "PUT" | "DELETE", body?: unknown) => Promise<Reply>;

function failure(status: number, write = false) {
	if (status === 401 || status === 403) return rejected("unauthorized");
	if (status >= 400 && status < 500) return rejected("refused");
	return write ? uncertain : rejected("gitlab_unavailable");
}

function draftId(data: unknown) {
	return data && typeof data === "object" && "id" in data && isPositiveSafeInteger(data.id) ? data.id : undefined;
}

function hasLineCode(data: unknown) {
	return (
		!!data &&
		typeof data === "object" &&
		"line_code" in data &&
		typeof data.line_code === "string" &&
		data.line_code.trim().length > 0
	);
}

async function verifyPublication(request: Request, created: ReadonlySet<number>) {
	// A successful bulk_publish (even 204) can leave individual failed drafts behind.
	for (let page = 1; page <= 10; page++) {
		const reply = await request(`/draft_notes?per_page=100&page=${page}`);
		if (!reply.ok || !Array.isArray(reply.data)) return false;
		for (const draft of reply.data) {
			const id = draftId(draft);
			if (!id || created.has(id)) return false;
		}
		if (!reply.nextPage) return true;
		if (reply.nextPage !== String(page + 1)) return false;
	}
	return false;
}

type Version = NonNullable<ReturnType<typeof parseLatestSavedVersion>>;

function position(comment: GitLabMrReviewComment, version: Version) {
	return {
		position_type: "text",
		base_sha: version.base,
		start_sha: version.start,
		head_sha: version.head,
		old_path: comment.oldPath ?? comment.path,
		new_path: comment.path,
		old_line: comment.oldLine ?? (comment.side === "base" ? comment.line : undefined),
		new_line: comment.newLine ?? (comment.side === "current" ? comment.line : undefined),
	};
}

async function publishReview(request: Request, input: GitLabMrReviewInput, latest: Version | undefined) {
	const { comments, overallComment, versionId } = input;
	const created = new Set<number>();
	const fallback = new Set(
		comments.filter((comment) => !latest?.start || latest.id !== versionId || comment.versionId !== versionId),
	);
	if (Buffer.byteLength(generalNote(overallComment, [...fallback])) > summaryLimit) return oversized;

	async function create(note: string, anchor?: GitLabMrReviewComment) {
		const body = anchor && latest ? { note, position: position(anchor, latest) } : { note };
		const reply = await request("/draft_notes", "POST", body);
		if (!reply.ok) {
			if (anchor && isPositionError(reply.status, reply.data)) {
				fallback.add(anchor);
				return undefined;
			}
			return created.size ? uncertain : failure(reply.status, true);
		}
		const id = draftId(reply.data);
		if (!id || created.has(id)) return uncertain;
		if (anchor && !hasLineCode(reply.data)) {
			// GitLab 19.6 accepts un-anchorable inline positions with 201 and line_code: null,
			// then fails them during bulk_publish; discard this unpublishable draft and fall back.
			const removed = await request(`/draft_notes/${id}`, "DELETE");
			if (!removed.ok) return uncertain;
			fallback.add(anchor);
			return undefined;
		}
		created.add(id);
		return undefined;
	}

	for (const comment of comments) {
		if (fallback.has(comment)) continue;
		const error = await create(comment.text, comment);
		if (error) return error;
	}
	const summary = generalNote(
		overallComment,
		comments.filter((comment) => fallback.has(comment)),
	);
	if (summary) {
		if (Buffer.byteLength(summary) > summaryLimit) return created.size ? uncertain : oversized;
		const error = await create(summary);
		if (error) return error;
	}
	if (!created.size) return rejected("refused");
	const published = await request("/draft_notes/bulk_publish", "POST");
	if (!published.ok || !(await verifyPublication(request, created))) return uncertain;
	return {
		status: "submitted",
		publishedInlineCount: comments.length - fallback.size,
		fallbackCount: fallback.size,
	} as const;
}

async function readOpenMr(request: Request) {
	const reply = await request("");
	if (!reply.ok) return failure(reply.status);
	const mr = reply.data;
	if (!mr || typeof mr !== "object" || !("state" in mr) || typeof mr.state !== "string")
		return rejected("gitlab_unavailable");
	if (mr.state !== "opened") return rejected("mr_not_open");
	return { status: "open", mr } as const;
}

type Action = { kind: "approve"; sha: string } | { kind: "draft" };

async function applyAction(request: Request, action: Action, initial: object | undefined) {
	// Publishing quick actions can close the MR without changing its SHA.
	const fresh = initial ? ({ status: "open", mr: initial } as const) : await readOpenMr(request);
	if (fresh.status !== "open") return fresh;
	const { mr } = fresh;
	let reply: Reply;
	if (action.kind === "approve") {
		if (!("sha" in mr) || mr.sha !== action.sha) return rejected("stale_version");
		reply = await request("/approve", "POST", { sha: action.sha });
		if (reply.status === 409) return rejected("stale_version");
	} else {
		if (!("draft" in mr) || typeof mr.draft !== "boolean") return rejected("gitlab_unavailable");
		if (mr.draft) return { status: "already_draft" } as const;
		if (!("title" in mr) || typeof mr.title !== "string" || !mr.title.trim()) return rejected("gitlab_unavailable");
		reply = await request("", "PUT", { title: `Draft: ${mr.title}` });
	}
	return reply.ok ? ({ status: "applied" } as const) : failure(reply.status, true);
}

export async function submitReview(
	input: GitLabMrReviewInput,
	url: string,
	token: string,
	signal: AbortSignal,
	requestTimeoutMs: number,
): Promise<GitLabMrReviewResult> {
	const send: Request = async (endpoint, method = "GET", body) => {
		if (signal.aborted) return { ok: false, status: 0 };
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), requestTimeoutMs);
		try {
			return await gitLabRequest({
				url: endpoint,
				token,
				method,
				body,
				signal: AbortSignal.any([signal, deadline.signal]),
				maxBytes: 2 * 1024 * 1024,
			});
		} finally {
			clearTimeout(timer);
		}
	};

	const request: Request = (path, method, body) => send(url + path, method, body);
	const { action, comments, overallComment, versionId } = input;
	const publish = comments.length > 0 || !!overallComment?.trim();
	if (publish) {
		const drafts = await request("/draft_notes?per_page=1");
		if (!drafts.ok) return failure(drafts.status);
		if (!Array.isArray(drafts.data)) return rejected("gitlab_unavailable");
		if (drafts.data.length || drafts.nextPage) return rejected("existing_draft_notes");
		// GitLab 19.6 deletes even failed drafts for bots, so disappearance
		// cannot establish publication for those credentials.
		const user = await send(new URL("/api/v4/user", url).href);
		if (!user.ok) return failure(user.status);
		const identity = user.data;
		if (!identity || typeof identity !== "object" || !("bot" in identity) || typeof identity.bot !== "boolean")
			return rejected("gitlab_unavailable");
		if (identity.bot) return rejected("refused", "Use a personal non-bot GitLab token to publish review comments.");
	}
	let latest: Version | undefined;
	if (comments.length || action === "approve") {
		const versions = await request("/versions?per_page=1");
		if (!versions.ok) return failure(versions.status);
		latest = parseLatestSavedVersion(versions.data);
		if (!latest) return rejected("gitlab_unavailable");
		if (action === "approve" && latest.id !== versionId) return rejected("stale_version");
	}
	let pending: Action | undefined;
	let initial: object | undefined;
	if (action !== "comment") {
		const open = await readOpenMr(request);
		if (open.status !== "open") return open;
		const { mr } = open;
		if (!publish) initial = mr;
		if (action === "approve") {
			if (!("sha" in mr) || !isFullGitSha(mr.sha)) return rejected("gitlab_unavailable");
			if (mr.sha !== latest?.head) return rejected("stale_version");
			pending = { kind: "approve", sha: mr.sha };
		} else {
			pending = { kind: "draft" };
		}
	}

	const result = publish
		? await publishReview(request, input, latest)
		: ({ status: "submitted", publishedInlineCount: 0, fallbackCount: 0 } as const);
	if (result.status !== "submitted") return result;
	if (!pending) return { ...result, actionStatus: "none" };
	const outcome = await applyAction(request, pending, initial);
	if (outcome.status === "applied" || outcome.status === "already_draft")
		return { ...result, actionStatus: outcome.status };
	const error =
		outcome.status === "uncertain"
			? ({ status: "uncertain", diagnostic: "Check the merge request in GitLab before retrying the action." } as const)
			: outcome;
	if (!publish) return error;
	return {
		...result,
		actionStatus: error.status === "uncertain" ? "uncertain" : "failed",
		diagnostic: error.diagnostic,
	};
}
