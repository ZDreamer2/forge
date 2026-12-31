import { comparisonIdentity, comparisonLabel, mrDiffLabel } from "../../../Internal/comparisonSelection";
import { type ReviewAnchor, type ReviewComment, reviewCitedPath, reviewLocationLabel } from "./reviewAnchor";

// Git paths may contain literal line breaks. Quote exceptional names only for display,
// including literal quotes and escapes so they cannot impersonate an encoded path.
export function reviewName(value: string) {
	const encoded = JSON.stringify(value);
	return encoded.slice(1, -1) === value ? value : encoded;
}

export function reviewSourceLabel({ comparison, pin }: ReviewAnchor) {
	const label = comparisonLabel(
		"repository" in comparison ? { ...comparison, repository: reviewName(comparison.repository) } : comparison,
	);
	if (comparison.kind === "chunk-plan") return `Synthetic ${label} · ${reviewName(comparison.planPath)}`;
	if (pin?.kind === "gitlab-mr") return `${label} · ${mrDiffLabel(pin)}`;
	if (pin?.kind === "git-commits" && comparison.kind === "git-commits") {
		const base = comparison.mode === "range" && pin.base ? `${pin.base.slice(0, 8)}..` : "";
		return `${label} · ${base}${pin.head.slice(0, 8)}`;
	}
	return label;
}

export function groupReviewComments(comments: readonly ReviewComment[]) {
	const groups = new Map<string, [ReviewComment, ...ReviewComment[]]>();
	for (const comment of comments) {
		const { comparison, pin, path } = comment;
		// Use full revisions, not the abbreviated display label or serialized object property order.
		const key = JSON.stringify([
			comparisonIdentity(comparison),
			pin?.base,
			pin?.head,
			pin?.kind === "gitlab-mr" ? pin.versionId : null,
			path,
		]);
		const group = groups.get(key);
		if (group) group.push(comment);
		else groups.set(key, [comment]);
	}
	return groups;
}

function citation(comment: ReviewComment) {
	const source = reviewSourceLabel(comment);
	if (comment.side === "current") return `${reviewName(comment.path)}:${comment.line} (${source})`;
	const rename = comment.basePath ? `, renamed to ${reviewName(comment.path)}` : "";
	return `${reviewName(reviewCitedPath(comment))} (${reviewLocationLabel(comment)}${rename} · ${source})`;
}

export function formatReviewMessage({
	workspaceName,
	comments,
	overallMessage,
	allowOverallOnly = false,
}: {
	workspaceName: string;
	comments: readonly ReviewComment[];
	overallMessage: string;
	allowOverallOnly?: boolean;
}) {
	if (!comments.length && !(allowOverallOnly && overallMessage.trim())) return null;
	const parts = [workspaceName.trim() ? `Review · ${reviewName(workspaceName.trim())}` : "Review"];
	if (overallMessage.trim()) parts.push(overallMessage.trim());
	let number = 0;
	for (const group of groupReviewComments(comments).values()) {
		for (const comment of group) {
			const quote = comment.quote.replace(/[\r\n]/g, " ");
			parts.push(`${++number}. ${citation(comment)}\n${quote.trim() ? `> ${quote}` : ">"}\n${comment.text.trim()}`);
		}
	}
	return parts.join("\n\n");
}
