import { type ComparisonSelection, isChunkPlanPath } from "../../comparison/index.ts";

/** URLSearchParams owns the only decoding pass, including literal percent signs in paths. */
export function parseComparisonQuery(url: string, file = false): ComparisonSelection | undefined {
	const query = new URL(url).searchParams;
	const allowed = new Set(["comparison", "planPath", ...(file ? ["path", "context"] : [])]);
	for (const key of query.keys()) if (!allowed.has(key) || query.getAll(key).length !== 1) return undefined;
	const comparison = query.get("comparison");
	if (comparison === null || comparison === "working-changes") {
		return query.has("planPath") ? undefined : { kind: "working-changes" };
	}
	if (comparison !== "chunk-plan") return undefined;
	const planPath = query.get("planPath");
	return planPath !== null && isChunkPlanPath(planPath) ? { kind: "chunk-plan", planPath } : undefined;
}
