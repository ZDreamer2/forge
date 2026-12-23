import { ActionIcon, Tooltip } from "@mantine/core";
import type { Ref } from "react";
import emblem from "../../Internal/Assets/forge-emblem.svg";
import { availabilityText, baseUrl, hubStatus, resumeUrl } from "./Internal/destination";
import { useServerHubSelection } from "./Lib/ServerHubData/ServerHubData";
import styles from "./WorkspaceSidebar.module.css";

type Props = {
	onWorkspaceClick?: (event: React.MouseEvent<HTMLAnchorElement>) => boolean;
	open: boolean;
	overlay: boolean;
	onCollapse: () => void;
	collapseRef: Ref<HTMLButtonElement>;
};

export function WorkspaceSidebar({ onWorkspaceClick, open, overlay, onCollapse, collapseRef }: Props) {
	const inspection = useServerHubSelection();
	const servers = inspection.data?.servers ?? [];
	const current = baseUrl(window.location.href);
	const { message, detail, warning } = hubStatus(inspection);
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
							href={resumeUrl(url)}
							onClick={(event) => {
								if (onWorkspaceClick?.(event) && overlay) onCollapse();
							}}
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
