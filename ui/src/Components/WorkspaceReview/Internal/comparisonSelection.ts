import type {
	GitCommitsSelection,
	GitLabMrIdentity,
	GitLabMrSelection,
	HistoricalComparisonIdentity,
} from "@forge/api-contract";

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

export function mrDiffLabel(pin: GitLabMrIdentity) {
	return pin.mergeResult
		? `merge result ${pin.base.slice(0, 8)}..${pin.head.slice(0, 8)}`
		: `saved diff ${pin.versionId}`;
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

export function destinationSearchFields(destination: Destination, path?: string): Record<string, string> {
	if (destination.kind !== "issue") {
		const fields = comparisonSearchFields(destination);
		if (path !== undefined) fields.path = path;
		return fields;
	}
	return destination.document === "spec" ? { view: "issue", document: "spec" } : { view: "issue" };
}

export function isPlanPath(path: unknown): path is string {
	return reviewPath(path, false) && !path.includes("\\") && (path === "ChunkPlan.md" || path.endsWith("/ChunkPlan.md"));
}

function segments(value: string) {
	return value.split("/").every((part) => !!part && part !== "." && part !== "..");
}

function reviewPath(value: unknown, literal: boolean, root = false): value is string {
	return (
		typeof value === "string" &&
		!value.includes("\0") &&
		(literal || !/^[A-Za-z]:/.test(value)) &&
		((root && value === ".") || (segments(value) && !value.split("/").some((part) => part.toLowerCase() === ".git")))
	);
}

export type ReviewLocation = { destination: Destination; path?: string | undefined };
export type HostMode = { readonly remoteWindow?: string | undefined; readonly sidebarHidden?: boolean | undefined };

const remoteWindowIdPattern = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isRemoteWindowId(value: unknown): value is string {
	return typeof value === "string" && remoteWindowIdPattern.test(value);
}

export function parseHostMode(search: Record<string, unknown>): HostMode {
	return {
		remoteWindow: isRemoteWindowId(search.window) ? search.window : undefined,
		sidebarHidden: search.sidebar === "hidden",
	};
}

export function withHostSearch(fields: Record<string, string>, host?: HostMode): Record<string, string> {
	return {
		...fields,
		...(host?.remoteWindow ? { window: host.remoteWindow } : {}),
		...(host?.sidebarHidden ? { sidebar: "hidden" } : {}),
	};
}

export function applyHostParams(params: URLSearchParams, host?: HostMode) {
	if (host?.remoteWindow) params.set("window", host.remoteWindow);
	if (host?.sidebarHidden && !params.has("sidebar")) params.set("sidebar", "hidden");
}

export function parseAddress(search: Record<string, unknown>): ReviewLocation | "resume" | undefined {
	if (search.window !== undefined && !isRemoteWindowId(search.window)) return undefined;
	if (search.sidebar !== undefined && search.sidebar !== "hidden") return undefined;
	const rest =
		search.window === undefined && search.sidebar === undefined
			? search
			: Object.fromEntries(Object.entries(search).filter(([key]) => key !== "window" && key !== "sidebar"));
	if (rest.resume === "1" && Object.keys(rest).length === 1) return "resume";
	const destination = parseSelection(rest);
	if (destination) return { destination, path: typeof rest.path === "string" ? rest.path : undefined };
}

function repositoryPath(value: unknown): value is string {
	return typeof value === "string" && (value === "." || (!/[\\:\0]/.test(value) && segments(value)));
}

function parseSelection(search: Record<string, unknown>): Destination | undefined {
	const { path, comparison, planPath, repo, mr, mode, commit, base, head } = search;
	if (search.view === "issue") {
		if (Object.keys(search).some((key) => key !== "view" && key !== "document")) return;
		const document = search.document === undefined ? "roadmap" : search.document;
		if (document === "roadmap" || document === "spec") return { kind: "issue", document };
		return;
	}
	const historical = comparison === "gitlab-mr" || comparison === "git-commits";
	if (path !== undefined && !reviewPath(path, historical, true)) return;
	const allowed = ["path", "comparison"];
	if (comparison === "chunk-plan") allowed.push("planPath");
	if (comparison === "gitlab-mr") allowed.push("repo", "mr");
	if (comparison === "git-commits") {
		allowed.push("repo", "mode", ...(mode === "single" ? ["commit"] : ["base", "head"]));
	}
	if (Object.keys(search).some((key) => !allowed.includes(key))) return;

	if (comparison === undefined || comparison === "working-changes") return { kind: "working-changes" };
	if (comparison === "chunk-plan") {
		if (isPlanPath(planPath)) {
			return { kind: "chunk-plan", planPath };
		}
	}
	if (
		comparison === "gitlab-mr" &&
		repositoryPath(repo) &&
		typeof mr === "string" &&
		/^[1-9][0-9]*$/.test(mr) &&
		Number.isSafeInteger(Number(mr))
	) {
		return { kind: "gitlab-mr", repository: repo, iid: Number(mr) };
	}
	if (comparison === "git-commits" && repositoryPath(repo)) {
		if (mode === "single" && isGitRevision(commit)) return { kind: comparison, repository: repo, mode, commit };
		if (mode === "range" && isGitRevision(base) && isGitRevision(head)) {
			return { kind: comparison, repository: repo, mode, base, head };
		}
	}
}
