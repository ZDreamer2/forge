import type { ServerHubAvailability } from "@forge/api-contract";
import { ActionIcon, Tooltip } from "@mantine/core";
import type { Ref } from "react";
import emblem from "../../Internal/Assets/forge-emblem.svg";
import { useServerHubSelection } from "./Lib/ServerHubData/ServerHubData";
import styles from "./WorkspaceSidebar.module.css";

function baseUrl(value: string) {
	const url = new URL(value);
	url.search = "";
	url.hash = "";
	url.pathname = url.pathname.replace(/\/$/, "");
	return url.href;
}

function availabilityText(availability: ServerHubAvailability) {
	const status = { unknown: "Availability unknown", reachable: "Reachable", unavailable: "Unavailable" };
	return `${status[availability.status]}${availability.stale ? " · stale observation" : ""}`;
}

type Props = {
	open: boolean;
	overlay: boolean;
	onCollapse: () => void;
	collapseRef: Ref<HTMLButtonElement>;
};

export function WorkspaceSidebar({ open, overlay, onCollapse, collapseRef }: Props) {
	const inspection = useServerHubSelection();
	const snapshot = inspection.data;
	const servers = snapshot?.servers ?? [];
	const current = baseUrl(window.location.href);
	let message = "";
	let detail = "";
	let warning = false;
	if (inspection.isPending) message = "Loading switcher…";
	else if (inspection.isError) {
		message = "Switcher unavailable";
		detail = `Could not read switcher information: ${inspection.error.message}. Reload the page to try again.`;
		warning = true;
	} else if (snapshot?.source.status === "unconfigured") {
		message = "Switcher not configured";
		detail = "No server hub is selected. Reload the page after configuring a hub to load destinations.";
	} else if (snapshot?.source.status === "configuration-unavailable") {
		message = "Switcher configuration unavailable";
		detail = `${snapshot.error ?? "The initial hub configuration is unavailable."} Reload the page after correcting configuration.`;
		warning = true;
	} else if (snapshot?.error) {
		message = "Hub list unavailable";
		detail = `${snapshot.error} ${snapshot.servers === null ? "No destinations have been learned." : "Retained destinations remain available; their recorded statuses are unchanged."} Reload the page to try again.`;
		warning = true;
	} else if (snapshot?.servers === null) message = "Waiting for hub list";
	else if (servers.length === 0) message = "No configured destinations";
	else if (snapshot?.stale) {
		message = "Stale hub list";
		detail =
			"This list was stale at the last inspection. Use workspace Refresh or reload the page to update switcher information.";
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
			<nav aria-label="Workspaces">
				{servers.map(({ id, name, url, availability }) => {
					const status = availabilityText(availability);
					return (
						<a
							key={id}
							href={url}
							className={styles.destination}
							aria-current={baseUrl(url) === current ? "page" : undefined}
							aria-label={`${name} · ${status}`}
						>
							<span
								className={styles.dot}
								data-status={availability.status}
								data-stale={availability.stale}
								aria-hidden="true"
							/>
							<span>
								{name}
								{(availability.status !== "reachable" || availability.stale) && <small>{status}</small>}
							</span>
						</a>
					);
				})}
			</nav>
		</aside>
	);
}
