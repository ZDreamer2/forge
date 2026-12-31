import type { ChunkPlanCatalog } from "@forge/api-contract";
import { Modal, TextInput } from "@mantine/core";
import { type KeyboardEvent, useRef, useState } from "react";
import { type Destination, type HostMode, issueRoadmap, workingChanges } from "../../Internal/comparisonSelection";
import type { useServerHubSelection } from "../../Lib/ServerHubData/ServerHubData";
import { availabilityText, baseUrl, hubStatus, resumeUrl } from "../WorkspaceSidebar/WorkspaceSidebarApi";
import styles from "./QuickOpen.module.css";

type Props = {
	host?: HostMode | undefined;
	onWorkspaceClick: (event: React.MouseEvent<HTMLAnchorElement>) => boolean;
	hub: ReturnType<typeof useServerHubSelection>;
	catalog: ChunkPlanCatalog | undefined;
	failed: boolean;
	onClose: () => void;
	onSelect: (selection: Destination) => void;
	onDialogChange: (kind: "mr" | "commits") => void;
};

export function QuickOpen({ host, onWorkspaceClick, hub, catalog, failed, onClose, onSelect, onDialogChange }: Props) {
	const [filter, setFilter] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const results = useRef<HTMLDivElement>(null);
	const term = filter.trim().toLowerCase();
	const matches = (name: string) => name.toLowerCase().includes(term);
	const planPath = catalog?.defaultPlanPath;
	const stale = failed || catalog?.stale;
	const views = [
		{ name: "Issue", open: () => onSelect(issueRoadmap) },
		...(planPath ? [{ name: "ChunkPlan", open: () => onSelect({ kind: "chunk-plan", planPath }) }] : []),
		{ name: "Changes", open: () => onSelect(workingChanges) },
		{ name: "Merge request", open: () => onDialogChange("mr") },
		{ name: "Commits", open: () => onDialogChange("commits") },
	].filter(
		({ name }) => matches(name === "Changes" ? "Working Changes" : name) || (name === "Merge request" && term === "mr"),
	);
	const servers = (hub.data?.servers ?? []).filter((server) => matches(server.name));
	const current = baseUrl(window.location.href);
	const { message, detail, warning } = hubStatus(hub);

	function navigate(event: KeyboardEvent) {
		if (event.nativeEvent.isComposing || !results.current || !(event.target instanceof HTMLElement)) return;
		const items = Array.from(results.current.querySelectorAll<HTMLElement>("button,a"));
		if (event.key === "Enter" && event.target === input.current) {
			event.preventDefault();
			items[0]?.click();
		} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const index = items.indexOf(event.target);
			if (event.key === "ArrowDown") items[index + 1]?.focus();
			else (items[index - 1] ?? input.current)?.focus();
		}
	}

	return (
		<Modal.Root opened onClose={onClose} returnFocus={false} size={460} yOffset="12vh" padding="sm">
			<Modal.Overlay />
			<Modal.Content aria-label="Quick open">
				<Modal.Body className={styles.body} onKeyDown={navigate}>
					<TextInput
						ref={input}
						data-autofocus
						type="search"
						aria-label="Find a view or workspace"
						placeholder="Find a view or workspace…"
						value={filter}
						onChange={(event) => {
							setFilter(event.currentTarget.value);
							if (results.current) results.current.scrollTop = 0;
						}}
					/>
					{message && (
						<div className={styles.feedback} data-warning={warning || hub.data?.stale} title={detail}>
							<span>{message}</span>
							{(warning || hub.data?.stale) && (
								<div>
									{hub.data?.servers?.length ? "Showing retained destinations. " : ""}Reload the page to update
									workspace information.
								</div>
							)}
						</div>
					)}
					<div className={styles.results} ref={results}>
						{views.map(({ name, open }) => (
							<button type="button" key={name} onClick={open}>
								{name}
								{name === "ChunkPlan" && stale && (
									<small title="Use workspace Refresh to update ChunkPlans">(stale)</small>
								)}
							</button>
						))}
						{servers.map(({ id, name, url, availability }) => {
							const status = availabilityText(availability);
							return (
								<a
									key={id}
									href={resumeUrl(url, host)}
									onClick={(event) => {
										if (onWorkspaceClick(event)) onClose();
									}}
									aria-current={baseUrl(url) === current ? "page" : undefined}
									aria-label={`${name} · ${status}`}
								>
									{name}
									{(availability.status !== "reachable" || availability.stale) && <small>{status}</small>}
								</a>
							);
						})}
						{!views.length && !servers.length && <div role="status">No matching destinations</div>}
					</div>
				</Modal.Body>
			</Modal.Content>
		</Modal.Root>
	);
}
