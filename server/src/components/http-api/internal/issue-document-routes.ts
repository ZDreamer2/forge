import { Hono } from "hono";
import type { CurrentIssueDocuments, IssueDocument } from "../../api-contract/index.ts";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import type {
	IssueDocument as DocumentResult,
	CurrentIssueDocuments as Snapshot,
} from "../../issue-documents/index.ts";
import { apiError } from "./wire.ts";

export type IssueDocumentRouteDeps = {
	inspectCurrentIssue: () => CurrentIssueContext;
	readIssueDocuments: (signal: AbortSignal, context: CurrentIssueContext) => Promise<Snapshot>;
	issueDocumentRequests: {
		run: <T>(
			work: (signal: AbortSignal, own: <R>(pending: Promise<R>) => Promise<R>) => Promise<T>,
			signal?: AbortSignal,
		) => Promise<T>;
	};
};

function projectDocument(document: DocumentResult): IssueDocument {
	const { path, status } = document;
	if (status === "available") return { path, status, content: document.content };
	if (status === "missing") return { path, status };
	const { reason } = document;
	return reason === "too_large" ? { path, status, reason, limitBytes: document.limitBytes } : { path, status, reason };
}

function project({ status, issue, stale, documents }: Snapshot): CurrentIssueDocuments {
	if (!issue) return { status, issue, stale, documents: null };
	const identity = { id: issue.id, forgeDirectory: issue.forgeDirectory };
	if (!documents) return { status, issue: identity, stale, documents };
	return {
		status,
		issue: identity,
		stale,
		documents: { roadmap: projectDocument(documents.roadmap), spec: projectDocument(documents.spec) },
	};
}

export function createIssueDocumentRoutes(deps: IssueDocumentRouteDeps) {
	const routes = new Hono();
	const path = "/issues/current/documents";
	routes.use(path, async (context, next) => {
		context.header("Cache-Control", "no-store");
		await next();
	});
	routes.get(path, async (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		const snapshot = await deps.issueDocumentRequests.run(
			(signal, own) => own(deps.readIssueDocuments(signal, deps.inspectCurrentIssue())),
			context.req.raw.signal,
		);
		return context.json(project(snapshot));
	});
	routes.all(path, (context) => {
		context.header("Allow", "GET, HEAD");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
