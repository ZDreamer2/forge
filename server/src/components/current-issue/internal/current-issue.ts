import { basename, isAbsolute, relative, sep } from "node:path";

export interface CurrentIssue {
	readonly id: string | null;
	readonly forgeDirectory: string;
}

export type CurrentIssueContext =
	| { readonly status: "selected"; readonly issue: CurrentIssue; readonly stale: boolean }
	| { readonly status: "none"; readonly issue: null; readonly stale: boolean }
	| { readonly status: "unavailable"; readonly issue: null; readonly stale: true };

export type IssueSelection =
	| { readonly available: true; readonly directory: string | undefined; readonly stale: boolean }
	| { readonly available: false; readonly stale: true };

export function resolveCurrentIssue(workspaceRoot: string, selection: IssueSelection): CurrentIssueContext {
	if (!selection.available) return { status: "unavailable", issue: null, stale: true };
	const { directory, stale } = selection;
	if (directory === undefined) return { status: "none", issue: null, stale };
	const local = relative(workspaceRoot, directory);
	const inside = local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
	return {
		status: "selected",
		issue: {
			// The naming convention supplies identity, not a tracker-specific lookup key.
			id: /^(\d+)(?:-|$)/u.exec(basename(directory))?.[1] ?? null,
			forgeDirectory: inside ? local.split(sep).join("/") || "." : directory,
		},
		stale,
	};
}
