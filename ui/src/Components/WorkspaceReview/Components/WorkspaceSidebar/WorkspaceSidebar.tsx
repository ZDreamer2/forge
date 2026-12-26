import type { ServerHubAvailability, WorkspaceSummary } from "@forge/api-contract";
import { ActionIcon, Tooltip } from "@mantine/core";
import { type Ref, useState } from "react";
import emblem from "../../Internal/Assets/forge-emblem.svg";
import type { HostMode } from "../../Internal/comparisonSelection";
import { useWorkspaceSummaries } from "../../Lib/WorkspaceSummariesData/WorkspaceSummariesData";
import { activity, sidebarAgents, workspaceActivity } from "./Internal/agents";
import {
	availabilityText,
	baseUrl,
	hubStatus,
	issueLabel,
	matchingSummary,
	outgoingDetails,
	outgoingLabel,
	resumeUrl,
} from "./Internal/destination";
import { useServerHubSelection } from "./Lib/ServerHubData/ServerHubData";
import { useWorkspaceAgents } from "./Lib/WorkspaceAgentsData/WorkspaceAgentsData";
import styles from "./WorkspaceSidebar.module.css";

type Props = {
	workspaceName?: string | undefined;
	host?: HostMode | undefined;
	onWorkspaceClick?: (event: React.MouseEvent<HTMLAnchorElement>) => boolean;
	open: boolean;
	overlay: boolean;
	onCollapse: () => void;
	collapseRef: Ref<HTMLButtonElement>;
};

export function SidebarIcon({ open }: { open: boolean }) {
	return (
		<svg
			viewBox="0 0 20 20"
			width="18"
			height="18"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="2" y="3" width="16" height="14" rx="2" />
			<path d={open ? "M8 3v14m6-10-3 3 3 3" : "M8 3v14m3-10 3 3-3 3"} />
		</svg>
	);
}

export function WorkspaceSidebar({
	workspaceName = "Workspace",
	host,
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
				<img src={emblem} alt="Forge" width={28} height={30} />
				<strong aria-hidden="true">Forge</strong>
				<ActionIcon ref={collapseRef} variant="subtle" color="gray" aria-label="Collapse sidebar" onClick={onCollapse}>
					<SidebarIcon open />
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
						host={host}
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
							host={host}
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
							<li key={key} className={styles.agent} data-activity={state}>
								<span className={styles.mark} data-activity={state} aria-hidden="true">
									{activity[state].mark}
								</span>
								<div>
									<span>
										{workspace} <span className={styles.slash}>/</span> <span>{tabName}</span>
									</span>
									<small>
										{kind !== null && (
											<>
												<span className={styles.kind}>{kind}</span> ·{" "}
											</>
										)}
										<span className={styles.activity}>{activity[state].label}</span>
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
	host?: HostMode | undefined;
	availability?: ServerHubAvailability;
	active: boolean;
	indicator: ReturnType<typeof workspaceActivity>;
	summary: WorkspaceSummary | string | undefined;
	onClick: React.MouseEventHandler<HTMLAnchorElement>;
};

function WorkspaceRow({ name, url, host, availability, active, indicator, summary, onClick }: RowProps) {
	const [expanded, setExpanded] = useState(false);
	const status = availability && availabilityText(availability);
	const outgoing =
		typeof summary === "string"
			? { text: "?", description: "Summary unavailable" }
			: summary && outgoingLabel(summary.outgoingCommits);
	const showStatus = availability && (availability.status !== "reachable" || availability.stale);
	const issue = typeof summary === "string" ? "Summary unavailable" : summary && issueLabel(summary.currentIssue);
	const stale = typeof summary !== "string" && summary?.currentIssue.stale;
	const fullIssue = stale ? `${issue} (stale)` : issue;
	return (
		<div className={styles.row}>
			<a
				href={resumeUrl(url, host)}
				onClick={onClick}
				className={styles.destination}
				aria-current={active ? "page" : undefined}
				aria-label={[name, status, fullIssue, indicator?.label].filter(Boolean).join(" · ")}
			>
				<span className={styles.mark} data-activity={indicator?.state} aria-hidden="true">
					{indicator?.mark}
				</span>
				<span className={styles.label} title={showStatus ? `${name} · ${status}` : name}>
					{name}
					{showStatus && <small>{status}</small>}
				</span>
				{issue && (
					<span className={styles.issue} title={fullIssue}>
						<span className={styles.label}>{issue}</span>
						{stale && <small> (stale)</small>}
					</span>
				)}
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
					{typeof summary === "string" ? summary : <OutgoingDetails summary={summary} />}
				</div>
			)}
		</div>
	);
}

function OutgoingDetails({ summary }: { summary: WorkspaceSummary }) {
	const { rows, notice } = outgoingDetails(summary.outgoingCommits.repositories);
	return (
		<>
			{rows.map(({ path, label }) => (
				<div key={path}>
					<strong>{path}</strong> · {label}
				</div>
			))}
			{notice}
		</>
	);
}
