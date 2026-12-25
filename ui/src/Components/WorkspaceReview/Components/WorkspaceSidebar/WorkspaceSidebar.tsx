import type { ServerHubAvailability, WorkspaceSummary } from "@forge/api-contract";
import { ActionIcon, Tooltip } from "@mantine/core";
import { type Ref, useState } from "react";
import emblem from "../../Internal/Assets/forge-emblem.svg";
import { useWorkspaceSummaries } from "../../Lib/WorkspaceSummariesData/WorkspaceSummariesData";
import { activity, sidebarAgents, workspaceActivity } from "./Internal/agents";
import {
	availabilityText,
	baseUrl,
	hubStatus,
	issueLabel,
	matchingSummary,
	outgoingLabel,
	repositoryLabel,
	resumeUrl,
} from "./Internal/destination";
import { useServerHubSelection } from "./Lib/ServerHubData/ServerHubData";
import { useWorkspaceAgents } from "./Lib/WorkspaceAgentsData/WorkspaceAgentsData";
import styles from "./WorkspaceSidebar.module.css";

type Props = {
	workspaceName?: string | undefined;
	onWorkspaceClick?: (event: React.MouseEvent<HTMLAnchorElement>) => boolean;
	open: boolean;
	overlay: boolean;
	onCollapse: () => void;
	collapseRef: Ref<HTMLButtonElement>;
};

export function WorkspaceSidebar({
	workspaceName = "Workspace",
	onWorkspaceClick,
	open,
	overlay,
	onCollapse,
	collapseRef,
}: Props) {
	const inspection = useServerHubSelection();
	const summaries = useWorkspaceSummaries();
	const servers = inspection.data?.servers ?? [];
	const current = baseUrl(window.location.href);
	const agents = useWorkspaceAgents();
	const { lookup, rows, failures, emptyMessage } = sidebarAgents(agents, inspection, current, workspaceName);
	const { message, detail, warning } = hubStatus(inspection);
	const showLocal = !inspection.isPending && !servers.some(({ url }) => baseUrl(url) === current);
	function navigate(event: React.MouseEvent<HTMLAnchorElement>) {
		if (onWorkspaceClick?.(event) && overlay) onCollapse();
	}
	return (
		<aside className={styles.sidebar} aria-label="Workspace navigation" hidden={!open} data-overlay={overlay}>
			<div className={styles.heading}>
				<img src={emblem} alt="Forge" width={30} height={32} />
				<strong aria-hidden="true">Forge</strong>
				<ActionIcon ref={collapseRef} variant="subtle" color="gray" aria-label="Collapse sidebar" onClick={onCollapse}>
					«
				</ActionIcon>
			</div>
			<h2>Workspaces</h2>
			{open && message && (
				<Tooltip
					label={detail || `${message}. Reload the page to update switcher information.`}
					multiline
					classNames={{ tooltip: styles.tooltip }}
					events={{ hover: true, focus: true, touch: false }}
				>
					{/* biome-ignore lint/a11y/noNoninteractiveTabindex: Switcher status help must be available on keyboard focus. */}
					<span className={styles.feedback} data-warning={warning} tabIndex={0}>
						{warning ? "⚠ " : ""}
						{message}
					</span>
				</Tooltip>
			)}
			{summaries.isError && (
				<span className={styles.summaryNotice} role="status">
					{summaries.data ? "Workspace summaries are stale" : "Workspace summaries unavailable"}
				</span>
			)}
			<nav aria-label="Workspaces">
				{showLocal && (
					<WorkspaceRow
						key="current"
						name={workspaceName}
						url={current}
						active
						indicator={workspaceActivity(lookup(current))}
						summary={summaries.data?.current}
						onClick={navigate}
					/>
				)}
				{servers.map(({ id, name, url, availability }) => {
					const active = baseUrl(url) === current;
					return (
						<WorkspaceRow
							key={`hub:${id}`}
							name={name}
							url={url}
							availability={availability}
							active={active}
							indicator={workspaceActivity(lookup(url, id))}
							summary={active ? summaries.data?.current : matchingSummary(summaries.data, id, url)}
							onClick={navigate}
						/>
					);
				})}
			</nav>
			<section className={styles.agents} aria-label="Agents">
				<h2>Agents</h2>
				{agents.notice && (
					<span className={styles.summaryNotice} role="status">
						{agents.notice}
					</span>
				)}
				{emptyMessage && <span className={styles.feedback}>{emptyMessage}</span>}
				{rows.length > 0 && (
					<ul>
						{rows.map(({ key, workspace, tabName, kind, state }) => (
							<li key={key} className={styles.agent}>
								<span className={styles.mark} data-activity={state} aria-hidden="true">
									{activity[state].mark}
								</span>
								<div>
									<span>
										{workspace} / {tabName}
									</span>
									<small>
										{kind !== null && `${kind} · `}
										{activity[state].label}
									</small>
								</div>
							</li>
						))}
					</ul>
				)}
				{failures.length > 0 && (
					<ul aria-label="Agent discovery failures" className={styles.summaryNotice}>
						{failures.map(({ url, workspace, diagnostic }) => (
							<li key={url}>
								<strong>{workspace}</strong>: <span>{diagnostic}</span>
							</li>
						))}
					</ul>
				)}
			</section>
		</aside>
	);
}

type RowProps = {
	name: string;
	url: string;
	availability?: ServerHubAvailability;
	active: boolean;
	indicator: ReturnType<typeof workspaceActivity>;
	summary: WorkspaceSummary | string | undefined;
	onClick: React.MouseEventHandler<HTMLAnchorElement>;
};

function WorkspaceRow({ name, url, availability, active, indicator, summary, onClick }: RowProps) {
	const [expanded, setExpanded] = useState(false);
	const status = availability && availabilityText(availability);
	const outgoing =
		typeof summary === "string"
			? { text: "?", description: "Summary unavailable" }
			: summary && outgoingLabel(summary.outgoingCommits);
	const issue = typeof summary === "string" ? "Summary unavailable" : summary && issueLabel(summary.currentIssue);
	return (
		<div className={styles.row}>
			<a
				href={resumeUrl(url)}
				onClick={onClick}
				className={styles.destination}
				aria-current={active ? "page" : undefined}
				aria-label={[name, status, issue, indicator?.label].filter(Boolean).join(" · ")}
			>
				<span className={styles.mark} data-activity={indicator?.state} aria-hidden="true">
					{indicator?.mark}
				</span>
				<span
					className={styles.dot}
					data-status={availability?.status}
					data-stale={availability?.stale}
					aria-hidden="true"
				/>
				<span>
					{name}
					{availability && (availability.status !== "reachable" || availability.stale) && <small>{status}</small>}
					{issue && <span className={styles.issue}>{issue}</span>}
				</span>
			</a>
			{outgoing && (
				<button
					type="button"
					className={styles.outgoing}
					aria-label={`Outgoing commits for ${name}`}
					aria-description={outgoing.description}
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					{outgoing.text}
					<span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
				</button>
			)}
			{expanded && summary !== undefined && (
				<div className={styles.details}>
					{typeof summary === "string"
						? summary
						: summary.outgoingCommits.repositories.length === 0
							? "No participating repositories."
							: summary.outgoingCommits.repositories.map((repo) => (
									<div key={repo.path}>
										<strong>{repo.path}</strong> · {repositoryLabel(repo)}
									</div>
								))}
				</div>
			)}
		</div>
	);
}
