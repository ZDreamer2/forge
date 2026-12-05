import { parseComparisonQuery } from "./comparison-query.ts";

/** URLSearchParams performs the single decoding pass; paths remain literal thereafter. */
export function parseFileQuery(url: string) {
	const query = new URL(url).searchParams;
	const selection = parseComparisonQuery(url, true);
	if (!selection) return undefined;
	const path = query.get("path");
	const historical = selection.kind === "gitlab-mr" || selection.kind === "git-commits";
	const canonical = (value: string | null): value is string =>
		value !== null &&
		value.length > 0 &&
		!value.includes("\0") &&
		// Historical paths are literal keys in a pinned Git inventory.
		(historical || (!value.includes("\\") && !/^[a-z]:/i.test(value))) &&
		value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
	if (!canonical(path)) return undefined;
	const context = query.get("context");
	if (context !== null && context !== "3" && context !== "all") return undefined;
	return { selection, path, context: context === "all" ? ("all" as const) : (3 as const) };
}
