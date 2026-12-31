import type { ServerHubAvailability, WorkspaceSummary } from "@forge/api-contract";
import { ActionIcon, Popover, Tooltip } from "@mantine/core";
import { createContext, type ReactNode, type Ref, useContext, useRef, useState } from "react";
import emblem from "../../Internal/Assets/forge-emblem.svg";
import { activity } from "../../Internal/agentActivity";
import type { HostMode } from "../../Internal/comparisonSelection";
import type { useServerHubSelection } from "../../Lib/ServerHubData/ServerHubData";
import { useWorkspaceAgents } from "../../Lib/WorkspaceAgentsData/WorkspaceAgentsData";
import { useWorkspaceSummaries } from "../../Lib/WorkspaceSummariesData/WorkspaceSummariesData";
import { sidebarAgents, workspaceActivity } from "./Internal/agents";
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
import styles from "./WorkspaceSidebar.module.css";

type NavigationProps = {
	workspaceName: string | undefined;
	inspection: ReturnType<typeof useServerHubSelection>;
	host: HostMode;
	onWorkspaceClick: (event: React.MouseEvent<HTMLAnchorElement>) => boolean;
};

type Props = {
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

function useDestinations({ workspaceName = "Workspace", inspection, host, onWorkspaceClick }: NavigationProps) {
	const summaries = useWorkspaceSummaries();
	const agents = useWorkspaceAgents();
	const current = baseUrl(window.location.href);
	const servers = inspection.data?.servers ?? [];
	const { lookup, rows, failures, emptyMessage } = sidebarAgents(agents, inspection, current, workspaceName);
	const destinations: Destination[] = servers.map(({ id, name, url, availability }) => {
		const active = baseUrl(url) === current;
		return {
			id: `hub:${id}`,
			name,
			url,
			availability,
			active,
			indicator: workspaceActivity(lookup(url, id)),
			summary: active ? summaries.data?.current : matchingSummary(summaries.data, id, url),
		};
	});
	const registration = destinations.find(({ active }) => active);
	if (!inspection.isPending && !registration) {
		destinations.unshift({
			id: "current",
			name: workspaceName,
			url: current,
			active: true,
			indicator: workspaceActivity(lookup(current)),
			summary: summaries.data?.current,
		});
	}
	return {
		name: registration?.name ?? workspaceName,
		destinations,
		host,
		onWorkspaceClick,
		feedback: hubStatus(inspection),
		summaryNotice: summaries.isError
			? summaries.data
				? "Workspace summaries are stale"
				: "Workspace summaries unavailable"
			: null,
		agents: { rows, failures, emptyMessage, notice: agents.notice },
	};
}

const NavigationContext = createContext<ReturnType<typeof useDestinations> | null>(null);

// One set of polling observers serves both surfaces without rerendering the review on each tick.
export function WorkspaceNavigationScope({ children, ...props }: NavigationProps & { children: ReactNode }) {
	const value = useDestinations(props);
	return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

function useNavigation() {
	const navigation = useContext(NavigationContext);
	if (!navigation) throw new Error("Workspace navigation requires WorkspaceNavigationScope");
	return navigation;
}

export function WorkspaceSidebar({ open, overlay, onCollapse, collapseRef }: Props) {
	const { agents } = useNavigation();
	const { rows, failures, emptyMessage } = agents;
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
			<WorkspaceList open={open} onResume={overlay ? onCollapse : undefined} />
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

type SwitcherProps = {
	root: string | undefined;
	address: string | undefined;
	disabled: boolean;
};

export function WorkspaceSwitcher({ root, address, disabled }: SwitcherProps) {
	const { name } = useNavigation();
	const trigger = useRef<HTMLButtonElement>(null);
	const [opened, setOpened] = useState<{ address: string | undefined }>();
	if (opened && (disabled || opened.address !== address)) setOpened(undefined);
	function dismiss() {
		setOpened(undefined);
		trigger.current?.focus({ preventScroll: true });
	}
	function navigate(event: React.KeyboardEvent<HTMLDivElement>) {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		const links = Array.from(event.currentTarget.querySelectorAll("a"));
		const index = event.target instanceof HTMLAnchorElement ? links.indexOf(event.target) : -1;
		if (event.key === "ArrowDown") (links[index + 1] ?? links[0])?.focus();
		else (links[index - 1] ?? links.at(-1))?.focus();
	}
	return (
		<Popover
			opened={!!opened}
			onDismiss={dismiss}
			trapFocus
			returnFocus={false}
			position="bottom-start"
			offset={4}
			shadow="md"
			width={288}
		>
			<h1 className={styles.identity} aria-label={name}>
				<Popover.Target>
					<button
						type="button"
						className={styles.trigger}
						title={root}
						ref={trigger}
						aria-label={`Switch workspace: ${name}`}
						onClick={() => setOpened(opened ? undefined : { address })}
					>
						<span className={styles.label}>{name}</span>
						<span aria-hidden="true">▾</span>
					</button>
				</Popover.Target>
			</h1>
			<Popover.Dropdown className={styles.picker} p={5} aria-label="Switch workspace" onKeyDown={navigate}>
				<WorkspaceList open picker onResume={dismiss} />
			</Popover.Dropdown>
		</Popover>
	);
}

function WorkspaceList({
	open,
	picker = false,
	onResume,
}: {
	open: boolean;
	picker?: boolean;
	onResume: (() => void) | undefined;
}) {
	const { destinations, feedback, summaryNotice, agents, host, onWorkspaceClick } = useNavigation();
	const { message, detail, warning } = feedback;
	function navigate(event: React.MouseEvent<HTMLAnchorElement>) {
		if (onWorkspaceClick(event)) onResume?.();
	}
	return (
		<>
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
			{summaryNotice && (
				<span className={styles.summaryNotice} role="status">
					{summaryNotice}
				</span>
			)}
			{picker && agents.notice && (
				<span className={styles.summaryNotice} role="status">
					{agents.notice}
				</span>
			)}
			<nav aria-label="Workspaces">
				{destinations.map((destination) => (
					<WorkspaceRow key={destination.id} {...destination} host={host} picker={picker} onClick={navigate} />
				))}
			</nav>
		</>
	);
}

type Destination = {
	id: string;
	name: string;
	url: string;
	availability?: ServerHubAvailability;
	active: boolean;
	indicator: ReturnType<typeof workspaceActivity>;
	summary: WorkspaceSummary | string | undefined;
};

type RowProps = Destination & {
	host: HostMode;
	picker: boolean;
	onClick: React.MouseEventHandler<HTMLAnchorElement>;
};

function WorkspaceRow({ name, url, host, availability, active, indicator, summary, picker, onClick }: RowProps) {
	const [expanded, setExpanded] = useState(false);
	const status = availability && availabilityText(availability);
	const outgoing = picker
		? undefined
		: typeof summary === "string"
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
				onFocus={picker ? (event) => event.currentTarget.scrollIntoView?.({ block: "nearest" }) : undefined}
				className={styles.destination}
				aria-current={active ? "page" : undefined}
				data-autofocus={picker && active ? true : undefined}
				aria-label={[name, status, fullIssue, indicator?.label].filter(Boolean).join(" · ")}
			>
				<span className={styles.mark} data-activity={indicator?.state} aria-hidden="true">
					{indicator?.mark}
				</span>
				<span className={styles.label} title={showStatus ? `${name} · ${status}` : name}>
					{name}
					{showStatus && <small>{status}</small>}
				</span>
				{picker && active && (
					<span className={styles.current} aria-hidden="true">
						Current
					</span>
				)}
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
