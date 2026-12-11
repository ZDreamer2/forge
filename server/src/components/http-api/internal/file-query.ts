import { parseComparisonQuery } from "./comparison-query.ts";

function canonicalFilePath(value: string | null, historical: boolean): value is string {
	return (
		value !== null &&
		value.length > 0 &&
		!value.includes("\0") &&
		// Historical paths are literal keys in a pinned Git inventory.
		(historical || (!value.includes("\\") && !/^[a-z]:/i.test(value))) &&
		value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
	);
}

/** URLSearchParams performs the single decoding pass; paths remain literal thereafter. */
export function parseFileQuery(url: string) {
	const query = new URL(url).searchParams;
	const selection = parseComparisonQuery(url, ["path", "context"]);
	if (!selection) return undefined;
	const path = query.get("path");
	const historical = selection.kind === "gitlab-mr" || selection.kind === "git-commits";
	if (!canonicalFilePath(path, historical)) return undefined;
	const context = query.get("context");
	if (context !== null && context !== "3" && context !== "all") return undefined;
	return { selection, path, context: context === "all" ? ("all" as const) : (3 as const) };
}

/** Content reads share canonical path and comparison validation without diff context. */
export function parseFileContentQuery(url: string) {
	const query = new URL(url).searchParams;
	const selection = parseComparisonQuery(url, ["path"]);
	if (!selection) return undefined;
	const path = query.get("path");
	const historical = selection.kind === "gitlab-mr" || selection.kind === "git-commits";
	if (!canonicalFilePath(path, historical)) return undefined;
	return { selection, path };
}
