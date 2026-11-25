export type ComparisonSelection =
	| { readonly kind: "working-changes" }
	| { readonly kind: "gitlab-mr"; readonly repository: string; readonly iid: number }
	| { readonly kind: "chunk-plan"; readonly planPath: string };

export function isChunkPlanPath(path: string): boolean {
	if (path.includes("\0") || path.includes("\\") || /^[a-z]:/i.test(path)) return false;
	const parts = path.split("/");
	return (
		parts.at(-1) === "ChunkPlan.md" &&
		parts.every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}

export function comparisonSelectionKey(selection: ComparisonSelection): string {
	switch (selection.kind) {
		case "working-changes":
			return JSON.stringify([selection.kind]);
		case "chunk-plan":
			return JSON.stringify([selection.kind, selection.planPath]);
		case "gitlab-mr":
			return JSON.stringify([selection.kind, selection.repository, selection.iid]);
	}
}
