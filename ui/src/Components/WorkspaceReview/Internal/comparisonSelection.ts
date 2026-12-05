import type { GitLabMrSelection, HistoricalComparisonIdentity } from "@forge/api-contract";

export type ComparisonSelection =
	| { kind: "working-changes" }
	| { kind: "chunk-plan"; planPath: string }
	| GitLabMrSelection;
export const workingChanges: ComparisonSelection = { kind: "working-changes" };

export function comparisonIdentity(selection: ComparisonSelection) {
	switch (selection.kind) {
		case "working-changes":
			return selection.kind;
		case "chunk-plan":
			return `chunk-plan:${selection.planPath}`;
		case "gitlab-mr":
			return JSON.stringify([selection.kind, selection.repository, selection.iid]);
	}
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

export function mrLabel(selection: GitLabMrSelection) {
	return `MR ${selection.repository} !${selection.iid}`;
}

export function comparisonQuery(selection: ComparisonSelection) {
	switch (selection.kind) {
		case "working-changes":
			return new URLSearchParams();
		case "chunk-plan":
			return new URLSearchParams({ comparison: selection.kind, planPath: selection.planPath });
		case "gitlab-mr":
			return new URLSearchParams({ comparison: selection.kind, repo: selection.repository, mr: String(selection.iid) });
	}
}
