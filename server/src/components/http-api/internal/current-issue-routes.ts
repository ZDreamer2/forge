import { Hono } from "hono";
import type { CurrentIssueContext, CurrentIssueSelectionInput, IssueChoices } from "../../api-contract/index.ts";
import type {
	IssueChoices as ChoicesSnapshot,
	CurrentIssueContext as IssueSnapshot,
} from "../../current-issue/index.ts";
import { readJsonBody } from "./json-body.ts";
import { apiError } from "./wire.ts";

export type CurrentIssueRouteDeps = {
	inspectCurrentIssue: () => IssueSnapshot;
	listIssueChoices: (clientSignal: AbortSignal) => Promise<ChoicesSnapshot>;
	selectCurrentIssue: (input: CurrentIssueSelectionInput, clientSignal: AbortSignal) => Promise<IssueSnapshot | null>;
};

function issueContext(snapshot: IssueSnapshot): CurrentIssueContext {
	if (snapshot.status === "selected") {
		return {
			status: "selected",
			issue: { id: snapshot.issue.id, forgeDirectory: snapshot.issue.forgeDirectory },
			stale: snapshot.stale,
		};
	}
	return snapshot.status === "unavailable"
		? { status: "unavailable", issue: null, stale: true }
		: { status: "none", issue: null, stale: snapshot.stale };
}

function parseSelection(text: string): CurrentIssueSelectionInput | undefined {
	// Check the single-property shape before JSON.parse would collapse duplicate keys.
	if (!/^\s*\{\s*"(?:[^"\\]|\\.)*"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*$/u.test(text)) return undefined;
	const value = JSON.parse(text) as Record<string, unknown>;
	if (typeof value.forgeDirectory === "string") return { forgeDirectory: value.forgeDirectory };
	return undefined;
}

export function createCurrentIssueRoutes({
	inspectCurrentIssue,
	listIssueChoices,
	selectCurrentIssue,
}: CurrentIssueRouteDeps) {
	const routes = new Hono();
	for (const path of ["/issues/current", "/issues/choices"]) {
		routes.use(path, async (context, next) => {
			context.header("Cache-Control", "no-store");
			await next();
		});
	}
	routes.get("/issues/current", (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		return context.json(issueContext(inspectCurrentIssue()));
	});
	routes.put("/issues/current", async (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		const input = await readJsonBody(context.req.raw, 4096, parseSelection);
		if (!input) return context.json(apiError("invalid_request"), 400);
		const selection = await selectCurrentIssue(input, context.req.raw.signal);
		if (!selection) return context.json(apiError("invalid_request"), 400);
		return context.json(issueContext(selection));
	});
	routes.all("/issues/current", (context) => {
		context.header("Allow", "GET, HEAD, PUT");
		return context.json(apiError("method_not_allowed"), 405);
	});
	routes.get("/issues/choices", async (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		const choices = await listIssueChoices(context.req.raw.signal);
		const result: IssueChoices = {
			status: choices.status,
			plansDirectory: choices.plansDirectory,
			entries: choices.entries.map(({ forgeDirectory }) => ({ forgeDirectory })),
		};
		return context.json(result);
	});
	routes.all("/issues/choices", (context) => {
		context.header("Allow", "GET, HEAD");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
