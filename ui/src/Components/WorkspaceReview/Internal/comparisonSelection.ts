export type ComparisonSelection = { kind: "working-changes" } | { kind: "chunk-plan"; planPath: string };
export const workingChanges: ComparisonSelection = { kind: "working-changes" };
export function comparisonIdentity(selection: ComparisonSelection) {
	return selection.kind === "working-changes" ? "working-changes" : `chunk-plan:${selection.planPath}`;
}
export function comparisonQuery(selection: ComparisonSelection) {
	return selection.kind === "working-changes"
		? new URLSearchParams()
		: new URLSearchParams({ comparison: selection.kind, planPath: selection.planPath });
}
