import { type ComparisonSelection, isChunkPlanPath } from "../../comparison/index.ts";
import { validRepositoryPath } from "../../workspace-config/index.ts";

/** URLSearchParams owns the only decoding pass, including literal percent signs in paths. */
export function parseComparisonQuery(url: string, file = false): ComparisonSelection | undefined {
	const query = new URL(url).searchParams;
	const comparison = query.get("comparison");
	const allowed = new Set(["comparison", ...(file ? ["path", "context"] : [])]);
	if (comparison === "chunk-plan") allowed.add("planPath");
	if (comparison === "gitlab-mr") {
		allowed.add("repo");
		allowed.add("mr");
	}
	for (const key of query.keys()) if (!allowed.has(key) || query.getAll(key).length !== 1) return undefined;
	if (comparison === null || comparison === "working-changes") return { kind: "working-changes" };
	if (comparison === "chunk-plan") {
		const planPath = query.get("planPath");
		return planPath !== null && isChunkPlanPath(planPath) ? { kind: "chunk-plan", planPath } : undefined;
	}
	if (comparison === "gitlab-mr") {
		const repository = query.get("repo");
		const rawIid = query.get("mr");
		if (!repository || !validRepositoryPath(repository) || !rawIid || !/^[1-9][0-9]*$/.test(rawIid)) return undefined;
		const iid = Number(rawIid);
		if (Number.isSafeInteger(iid)) return { kind: "gitlab-mr", repository, iid };
	}
	return undefined;
}
