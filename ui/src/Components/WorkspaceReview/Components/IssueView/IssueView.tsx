import type { CurrentIssueDocuments } from "@forge/api-contract";
import { Button } from "@mantine/core";
import { type ReactNode, useState } from "react";
import {
	type Destination,
	destinationSearchFields,
	type IssueSelection,
	isPlanPath,
} from "../../Internal/comparisonSelection";
import type { useCurrentIssue } from "../../Lib/CurrentIssueData/CurrentIssueData";
import { useIssueDocuments } from "../../Lib/IssueDocumentsData/IssueDocumentsData";
import { MarkdownPreview } from "../MarkdownPreview/MarkdownPreview";
import { reasonText } from "./Internal/reasonText";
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
						{data?.documents && (
							<>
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
								<div className={styles.path}>{data.documents[document].path}</div>
								<Reading documents={data.documents} document={document} onSelect={onSelect} />
							</>
						)}
					</>
				)}
			</div>
		</main>
	);
}

function Reading({ documents, document, onSelect }: Pick<Props, "document" | "onSelect"> & { documents: Documents }) {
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
			<MarkdownPreview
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
		</>
	);
}
