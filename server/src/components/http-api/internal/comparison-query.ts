import { type ComparisonSelection, isChunkPlanPath, isGitRevision } from "../../comparison/index.ts";
import { validRepositoryPath } from "../../workspace-config/index.ts";

/** URLSearchParams owns the only decoding pass, including literal percent signs in paths. */
export function parseComparisonQuery(url: string, file = false): ComparisonSelection | undefined {
	const query = new URL(url).searchParams;
	const comparison = query.get("comparison");
	const mode = query.get("mode");
	const allowed = new Set(["comparison", ...(file ? ["path", "context"] : [])]);
	if (comparison === "chunk-plan") allowed.add("planPath");
	if (comparison === "gitlab-mr") {
		allowed.add("repo");
		allowed.add("mr");
	}
	if (comparison === "git-commits") {
		allowed.add("repo");
		allowed.add("mode");
		if (mode === "single") allowed.add("commit");
		if (mode === "range") {
			allowed.add("base");
			allowed.add("head");
		}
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
	if (comparison === "git-commits") {
		const repository = query.get("repo");
		if (!repository || !validRepositoryPath(repository)) return undefined;
		if (mode === "single") {
			const commit = query.get("commit");
			if (commit !== null && isGitRevision(commit)) return { kind: "git-commits", repository, mode, commit };
		}
		if (mode === "range") {
			const base = query.get("base");
			const head = query.get("head");
			if (base !== null && head !== null && isGitRevision(base) && isGitRevision(head))
				return { kind: "git-commits", repository, mode, base, head };
		}
	}
	return undefined;
}
