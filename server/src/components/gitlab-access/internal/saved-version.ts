export function isPositiveSafeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isFullGitSha(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

export interface SavedVersion {
	readonly id: number;
	readonly base: string;
	readonly head: string;
	readonly start?: string;
}

export function parseLatestSavedVersion(data: unknown): SavedVersion | undefined {
	const first: unknown = Array.isArray(data) ? data[0] : undefined;
	if (!first || typeof first !== "object") return;
	const {
		id,
		base_commit_sha: base,
		head_commit_sha: head,
		start_commit_sha: start,
	} = first as Record<string, unknown>;
	if (
		!isPositiveSafeInteger(id) ||
		!isFullGitSha(base) ||
		!isFullGitSha(head) ||
		(start != null && !isFullGitSha(start))
	)
		return;
	return { id, base, head, ...(start ? { start } : {}) };
}
