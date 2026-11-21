import { Hono } from "hono";
import type { CurrentIssueContext } from "../../api-contract/index.ts";
import type { CurrentIssueContext as IssueContext } from "../../current-issue/index.ts";
import { apiError } from "./wire.ts";

export type CurrentIssueRouteDeps = {
	inspectCurrentIssue: () => IssueContext;
};

export function createCurrentIssueRoutes({ inspectCurrentIssue }: CurrentIssueRouteDeps) {
	const routes = new Hono();
	routes.get("/current-issue", (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		const snapshot = inspectCurrentIssue();
		const result: CurrentIssueContext =
			snapshot.status === "selected"
				? {
						status: "selected",
						issue: { id: snapshot.issue.id, forgeDirectory: snapshot.issue.forgeDirectory },
						stale: snapshot.stale,
					}
				: snapshot.status === "unavailable"
					? { status: "unavailable", issue: null, stale: true }
					: { status: "none", issue: null, stale: snapshot.stale };
		context.header("Cache-Control", "no-store");
		return context.json(result);
	});
	routes.all("/current-issue", (context) => {
		context.header("Allow", "GET, HEAD");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
