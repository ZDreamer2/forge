import { Hono } from "hono";
import type {
	CurrentIssueDocuments,
	IssueDocument,
	IssueRoadmapDocument,
	RoadmapDetailNode,
	RoadmapRootNode,
	RoadmapStructure,
} from "../../api-contract/index.ts";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import type {
	IssueDocument as DocumentResult,
	IssueRoadmapDocument as RoadmapResult,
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

function projectUnavailable(
	document: Exclude<DocumentResult, { status: "available" }>,
): Exclude<IssueDocument, { status: "available" }> {
	const { path, status } = document;
	if (status === "missing") return { path, status };
	const { reason } = document;
	return reason === "too_large" ? { path, status, reason, limitBytes: document.limitBytes } : { path, status, reason };
}

function projectDocument(document: DocumentResult): IssueDocument {
	if (document.status !== "available") return projectUnavailable(document);
	const { path, status, content } = document;
	return { path, status, content };
}

function projectDetail({ kind, line, text, children }: RoadmapDetailNode): RoadmapDetailNode {
	return { kind, line, text, children: children.map(projectDetail) };
}

function projectRoot(node: RoadmapRootNode): RoadmapRootNode {
	const { kind, line, title } = node;
	if (kind === "group")
		return {
			kind,
			line,
			title,
			children: node.children.map((child) => (child.kind === "detail" ? projectDetail(child) : projectRoot(child))),
		};
	return { kind, line, title, number: node.number, status: node.status, details: node.details.map(projectDetail) };
}

function projectStructure(value: RoadmapStructure): RoadmapStructure {
	const { status } = value;
	if (status === "invalid")
		return { status, diagnostics: value.diagnostics.map(({ line, message }) => ({ line, message })) };
	return { status, intro: value.intro, items: value.items.map(projectRoot) };
}

function projectRoadmap(document: RoadmapResult): IssueRoadmapDocument {
	if (document.status !== "available") return projectUnavailable(document);
	const { path, status, content, structure } = document;
	return { path, status, content, structure: projectStructure(structure) };
}

function project({ status, issue, stale, documents }: Snapshot): CurrentIssueDocuments {
	if (!issue) return { status, issue, stale, documents: null };
	const identity = { id: issue.id, forgeDirectory: issue.forgeDirectory };
	if (!documents) return { status, issue: identity, stale, documents };
	return {
		status,
		issue: identity,
		stale,
		documents: { roadmap: projectRoadmap(documents.roadmap), spec: projectDocument(documents.spec) },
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
