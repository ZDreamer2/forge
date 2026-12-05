export type GitCommitsSelection = { readonly kind: "git-commits"; readonly repository: string } & (
	| { readonly mode: "single"; readonly commit: string }
	| { readonly mode: "range"; readonly base: string; readonly head: string }
);

export type ComparisonSelection =
	| { readonly kind: "working-changes" }
	| { readonly kind: "gitlab-mr"; readonly repository: string; readonly iid: number }
	| GitCommitsSelection
	| { readonly kind: "chunk-plan"; readonly planPath: string };

export function isGitRevision(value: string): boolean {
	if (!value.trim() || /^[-^]|[\0\r\n]/.test(value) || Buffer.byteLength(value) > 1024) return false;
	// Commit-message patterns and brace modifiers may contain punctuation that is special outside them.
	if (value.startsWith(":/")) return value.length > 2;
	const revision = value.replace(/[@^]\{[^}]*\}/g, "");
	return !/:|\.\.|\^[!@-]/.test(revision);
}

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
		case "git-commits":
			return JSON.stringify(
				selection.mode === "single"
					? [selection.kind, selection.repository, selection.mode, selection.commit]
					: [selection.kind, selection.repository, selection.mode, selection.base, selection.head],
			);
	}
}
