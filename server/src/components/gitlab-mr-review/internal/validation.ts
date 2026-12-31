import { relative, resolve, sep } from "node:path";
import { isPositiveSafeInteger } from "../../gitlab-access/index.ts";
import { inside, type RepositoryResolution, repositoryExclusions } from "../../workspace-repositories/index.ts";
import type { GitLabMrReviewComment, GitLabMrReviewInput } from "./types.ts";

function validString(value: string) {
	return value.isWellFormed() && !value.includes("\0");
}

function validPath(value: string) {
	return (
		validString(value) &&
		value.split("/").every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}

function validAnchor({ line, oldLine, newLine, side, quote, text, versionId }: GitLabMrReviewComment) {
	return (
		isPositiveSafeInteger(versionId) &&
		isPositiveSafeInteger(line) &&
		(oldLine === undefined || isPositiveSafeInteger(oldLine)) &&
		(newLine === undefined || isPositiveSafeInteger(newLine)) &&
		((oldLine === undefined && newLine === undefined) || (side === "base" ? oldLine : newLine) === line) &&
		validString(quote) &&
		validString(text) &&
		text.trim().length > 0
	);
}

export function prepareReview(input: GitLabMrReviewInput, root: string, repositories: readonly RepositoryResolution[]) {
	const { repository, iid, versionId, action, overallComment, comments } = input;
	if (
		(repository !== "." && (!validPath(repository) || /[\\:]/.test(repository))) ||
		!isPositiveSafeInteger(iid) ||
		!isPositiveSafeInteger(versionId) ||
		(overallComment !== undefined && !validString(overallComment)) ||
		(action === "comment" && !comments.length && !overallComment?.trim())
	)
		return undefined;

	const declared = repositories.find(({ path }) => path === repository);
	const gitRoot = declared?.status === "available" ? declared.gitRoot : undefined;
	const participant = repository === "." ? root : gitRoot;
	const exclusions = gitRoot && participant ? repositoryExclusions(root, repository, participant, repositories) : [];
	// Historical keys need not exist on disk. Map the declared prefix to its canonical
	// location before checking nested boundaries, including aliases of child repos.
	function gitPath(path: string) {
		if (!validPath(path) || (repository !== "." && !path.startsWith(`${repository}/`))) return undefined;
		const local = repository === "." ? path : path.slice(repository.length + 1);
		if (!gitRoot || !participant) return local;
		const absolute = resolve(participant, local);
		if (!inside(participant, absolute) || exclusions.some((boundary) => inside(boundary, absolute))) return undefined;
		return relative(gitRoot, absolute).split(sep).join("/");
	}
	const converted: GitLabMrReviewComment[] = [];
	for (const comment of comments) {
		const path = gitPath(comment.path);
		const oldPath = comment.oldPath === undefined ? undefined : gitPath(comment.oldPath);
		if (!path || (comment.oldPath !== undefined && !oldPath) || !validAnchor(comment)) return undefined;
		converted.push({ ...comment, path, ...(oldPath && { oldPath }) });
	}
	return { ...input, comments: converted };
}
