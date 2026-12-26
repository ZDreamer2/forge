import type { CurrentIssueDocuments, RoadmapDiagnostic } from "@forge/api-contract";
import { Button } from "@mantine/core";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import {
	type Destination,
	destinationSearchFields,
	type IssueSelection,
	isPlanPath,
} from "../../Internal/comparisonSelection";
import type { useCurrentIssue } from "../../Lib/CurrentIssueData/CurrentIssueData";
import { useIssueDocuments } from "../../Lib/IssueDocumentsData/IssueDocumentsData";
import { MarkdownPreview } from "../MarkdownPreview/MarkdownPreview";
import { RoadmapSchema } from "./Components/RoadmapSchema/RoadmapSchema";
import { reasonText } from "./Internal/reasonText";
import { highlightLines } from "./Internal/roadmapLines";
import styles from "./IssueView.module.css";

type Documents = NonNullable<CurrentIssueDocuments["documents"]>;
type Props = {
	document: IssueSelection["document"];
	header: ReturnType<typeof useCurrentIssue>;
	workspaceError: ReactNode;
	onSelect: (destination: Destination) => void;
};
const names = { roadmap: "IssueRoadmap.md", spec: "IssueSpec.md" };

export function IssueView({ document, header, workspaceError, onSelect }: Props) {
	const query = useIssueDocuments();
	const { data } = query;
	// Either read may retain an older result after a failed Refresh. Even a stale
	// header identifies the issue the reader will attribute this text to.
	const mismatch =
		header.data &&
		data &&
		(header.data.status === "selected"
			? header.data.issue.forgeDirectory !== data.issue?.forgeDirectory
			: header.data.status !== data.status);
	const loading = <p role="status">Loading issue documents…</p>;
	const retry = (
		<Button size="compact-xs" disabled={query.isFetching} onClick={() => void query.refetch()}>
			Retry issue documents
		</Button>
	);
	return (
		<main key={data?.documents?.[document].path} className={styles.main}>
			<div className={styles.column}>
				{workspaceError}
				{mismatch ? (
					query.isFetching || header.isFetching ? (
						loading
					) : (
						<p role="alert">Issue documents and the current issue disagree. Use Refresh workspace to update both.</p>
					)
				) : (
					<>
						{query.isError && <div role="alert">Could not load issue documents. {retry}</div>}
						{query.isPending && loading}
						{data && (query.isError || header.reloadFailed || data.stale) && data.status !== "unavailable" && (
							<p role="alert">Issue documents may be stale. Use Refresh workspace to update the current issue.</p>
						)}
						{data?.status === "none" && <p>No current issue. Choose an issue in the workspace header.</p>}
						{data?.status === "unavailable" && (
							<p role="alert">Current issue unavailable. Use Refresh workspace to reload configuration.</p>
						)}
						{data?.status === "unlistable" && (
							<div role="alert">
								Cannot read the issue directory <code>{data.issue.forgeDirectory}</code>. {!query.isError && retry}
							</div>
						)}
						{data?.documents && <Reading documents={data.documents} document={document} onSelect={onSelect} />}
					</>
				)}
			</div>
		</main>
	);
}

function Reading({ documents, document, onSelect }: Pick<Props, "document" | "onSelect"> & { documents: Documents }) {
	const [view, setView] = useState<"Schema" | "Markdown">("Schema");
	const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
	const active = documents[document];
	const structure =
		document === "roadmap" && documents.roadmap.status === "available" ? documents.roadmap.structure : undefined;
	const valid = structure?.status === "valid";
	if (!valid && view !== "Schema") setView("Schema");
	function toggle(number: number) {
		setOpen((previous) => {
			const next = new Set(previous);
			if (!next.delete(number)) next.add(number);
			return next;
		});
	}
	return (
		<>
			<div className={styles.toolbar}>
				<fieldset className={styles.switch} aria-label="Issue documents">
					{(["roadmap", "spec"] as const).map((key) => (
						<button
							type="button"
							key={key}
							aria-pressed={document === key}
							onClick={() => onSelect({ kind: "issue", document: key })}
						>
							{names[key]}
						</button>
					))}
				</fieldset>
				{valid && (
					<fieldset className={styles.switch} aria-label="Roadmap view">
						{(["Schema", "Markdown"] as const).map((mode) => (
							<button type="button" key={mode} aria-pressed={view === mode} onClick={() => setView(mode)}>
								{mode}
							</button>
						))}
					</fieldset>
				)}
			</div>
			<div className={styles.path}>{active.path}</div>
			{valid && view === "Schema" ? (
				<RoadmapSchema structure={structure} open={open} onToggle={toggle} />
			) : (
				<DocumentMarkdown
					documents={documents}
					document={document}
					onSelect={onSelect}
					diagnostics={structure?.status === "invalid" ? structure.diagnostics : undefined}
				/>
			)}
		</>
	);
}

function InvalidRoadmap({
	diagnostics,
	content,
	children,
}: {
	diagnostics: readonly RoadmapDiagnostic[];
	content: string;
	children: ReactNode;
}) {
	const body = useRef<HTMLDivElement>(null);
	const [targets, setTargets] = useState<ReadonlyMap<number, HTMLElement>>(new Map());
	// biome-ignore lint/correctness/useExhaustiveDependencies: Refresh can replace the rendered block without changing the diagnostics.
	useLayoutEffect(() => {
		if (!body.current) return;
		const { targets, cleanup } = highlightLines(body.current, diagnostics);
		setTargets(targets);
		return cleanup;
	}, [diagnostics, content]);
	return (
		<>
			<section className={styles.roadmapErrors}>
				<h2>Invalid IssueRoadmap.md</h2>
				{diagnostics.map(({ line, message }, index) => {
					const target = targets.get(line);
					const label = (
						<>
							<strong>Line {line}:</strong> {message}
						</>
					);
					const key = `${line}:${index}`;
					return target ? (
						<button
							type="button"
							key={key}
							onClick={() => {
								target.focus();
								target.scrollIntoView?.({ block: "nearest" });
							}}
						>
							{label}
						</button>
					) : (
						<div key={key}>{label}</div>
					);
				})}
			</section>
			<div className={styles.invalidMarkdown} ref={body}>
				{children}
			</div>
		</>
	);
}

function DocumentMarkdown({
	documents,
	document,
	onSelect,
	diagnostics,
}: Pick<Props, "document" | "onSelect"> & {
	documents: Documents;
	diagnostics: readonly RoadmapDiagnostic[] | undefined;
}) {
	const [notice, setNotice] = useState<string>();
	const active = documents[document];
	const sibling = document === "roadmap" ? "spec" : "roadmap";
	if (active.status === "missing")
		return (
			<p>
				{names[document]} is missing.{" "}
				{documents[sibling].status === "available" && `Select ${names[sibling]} to read it.`}
			</p>
		);
	if (active.status === "unreadable")
		return (
			<p role="alert">
				{names[document]} cannot be displayed. {reasonText(active)}
			</p>
		);
	function target(path: string): Destination | undefined {
		if (path === documents.roadmap.path) return { kind: "issue", document: "roadmap" };
		if (path === documents.spec.path) return { kind: "issue", document: "spec" };
		if (isPlanPath(path)) return { kind: "chunk-plan", planPath: path };
	}
	const preview = (
		<MarkdownPreview
			annotateLines={!!diagnostics}
			content={active.content}
			filePath={active.path}
			resolveWorkspaceHref={(path) => {
				const next = target(path);
				return next ? `/?${new URLSearchParams(destinationSearchFields(next))}` : undefined;
			}}
			onWorkspaceLink={(path) => {
				const next = target(path);
				if (next) onSelect(next);
			}}
			onUnsupportedLink={setNotice}
		/>
	);
	return (
		<>
			{notice !== undefined && (
				<div className={styles.notice} role="status">
					Forge cannot open this link
					{notice && (
						<>
							{" "}
							· <code>{notice}</code>
						</>
					)}
					.{" "}
					<Button size="compact-xs" onClick={() => setNotice(undefined)}>
						Dismiss
					</Button>
				</div>
			)}
			{diagnostics ? (
				<InvalidRoadmap diagnostics={diagnostics} content={active.content}>
					{preview}
				</InvalidRoadmap>
			) : (
				preview
			)}
		</>
	);
}
