import type { GitCommitsSelection, GitLabMrSelection, HistoricalComparisonIdentity } from "@forge/api-contract";

export type ComparisonSelection =
	| { kind: "working-changes" }
	| { kind: "chunk-plan"; planPath: string }
	| GitLabMrSelection
	| GitCommitsSelection;
export const workingChanges: ComparisonSelection = { kind: "working-changes" };

export function comparisonIdentity(selection: ComparisonSelection) {
	return JSON.stringify(comparisonSearchFields(selection));
}

export function isGitRevision(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!value.trim() ||
		/^[-^]|[\0\r\n]/.test(value) ||
		new TextEncoder().encode(value).length > 1024
	)
		return false;
	// Mirror the wire grammar. Commit-message patterns and brace modifiers can contain punctuation.
	if (value.startsWith(":/")) return value.length > 2;
	const revision = value.replace(/[@^]\{[^}]*\}/g, "");
	return !/:|\.\.|\^[!@-]/.test(revision);
}

export function sameHistoricalPin(
	left: HistoricalComparisonIdentity | undefined,
	right: HistoricalComparisonIdentity | undefined,
): boolean {
	if (!left || !right || left.repository !== right.repository || left.base !== right.base || left.head !== right.head)
		return false;
	if (left.kind === "gitlab-mr")
		return right.kind === "gitlab-mr" && left.iid === right.iid && left.versionId === right.versionId;
	return right.kind === "git-commits";
}

export function comparisonLabel(selection: ComparisonSelection) {
	switch (selection.kind) {
		case "working-changes":
			return "Working Changes";
		case "chunk-plan":
			return "ChunkPlan";
		case "gitlab-mr":
			return `MR ${selection.repository} !${selection.iid}`;
		case "git-commits": {
			const revisions = selection.mode === "single" ? selection.commit : `${selection.base} → ${selection.head}`;
			return `Commits · ${selection.repository} · ${revisions}`;
		}
	}
}

export function comparisonSearchFields(selection: ComparisonSelection): Record<string, string> {
	switch (selection.kind) {
		case "working-changes":
			return {};
		case "chunk-plan":
			return { comparison: selection.kind, planPath: selection.planPath };
		case "gitlab-mr":
			return { comparison: selection.kind, repo: selection.repository, mr: String(selection.iid) };
		case "git-commits": {
			const fields = { comparison: selection.kind, repo: selection.repository, mode: selection.mode };
			return selection.mode === "single"
				? { ...fields, commit: selection.commit }
				: { ...fields, base: selection.base, head: selection.head };
		}
	}
}

export function comparisonQuery(selection: ComparisonSelection) {
	return new URLSearchParams(comparisonSearchFields(selection));
}

// A linked plan can outlive the issue and catalog that supplied it.
export function planIdentityLabel(planPath: string) {
	return planPath.split("/").slice(-3, -1).join(" / ") || planPath;
}

export type IssueSelection = { kind: "issue"; document: "roadmap" | "spec" };
export type Destination = ComparisonSelection | IssueSelection;
export const issueRoadmap: IssueSelection = { kind: "issue", document: "roadmap" };

export function destinationSearchFields(destination: Destination): Record<string, string> {
	if (destination.kind !== "issue") return comparisonSearchFields(destination);
	return destination.document === "spec" ? { view: "issue", document: "spec" } : { view: "issue" };
}

export function isPlanPath(path: unknown): path is string {
	return reviewPath(path, false) && !path.includes("\\") && (path === "ChunkPlan.md" || path.endsWith("/ChunkPlan.md"));
}

export function segments(value: string) {
	return value.split("/").every((part) => !!part && part !== "." && part !== "..");
}

export function reviewPath(value: unknown, literal: boolean, root = false): value is string {
	return (
		typeof value === "string" &&
		!value.includes("\0") &&
		(literal || !/^[A-Za-z]:/.test(value)) &&
		((root && value === ".") || (segments(value) && !value.split("/").some((part) => part.toLowerCase() === ".git")))
	);
}
