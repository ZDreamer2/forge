import type {
	CurrentIssueContext,
	ServerHubAvailability,
	WorkspaceOutgoingCommits,
	WorkspaceOutgoingRepository,
	WorkspaceSummaries,
} from "@forge/api-contract";
import type { useServerHubSelection } from "../Lib/ServerHubData/ServerHubData";
export function baseUrl(value: string) {
	const url = new URL(value);
	url.search = "";
	url.hash = "";
	url.pathname = url.pathname.replace(/\/$/, "");
	return url.href;
}

export function resumeUrl(value: string) {
	return `${baseUrl(value)}?resume=1`;
}

export function matchingSummary(data: WorkspaceSummaries | undefined, id: string, url: string) {
	const entry = data?.servers?.find((server) => server.id === id && baseUrl(server.url) === baseUrl(url));
	return entry?.status === "unavailable" ? entry.error : entry?.summary;
}

export function issueLabel(context: CurrentIssueContext) {
	const stale = context.stale ? " (stale)" : "";
	if (context.status !== "selected") {
		const label = context.status === "none" ? "No current issue" : "Current issue unavailable";
		return { label: label + stale };
	}
	const { forgeDirectory, id } = context.issue;
	const name = forgeDirectory.split("/").at(-1) ?? "";
	const prefix = `${id}-`;
	if (id && /^\d+$/.test(id) && name.startsWith(prefix) && name.length > prefix.length) {
		return { label: name.slice(prefix.length), href: `https://rm.bico.su/issues/${id}`, stale };
	}
	return { label: name + stale };
}

export function outgoingLabel({ max, repositories }: WorkspaceOutgoingCommits) {
	if (max === null) return { text: "?", description: "Outgoing counts unavailable" };
	const partial = repositories.some((repo) => repo.status === "unavailable");
	return {
		text: [max > 0 && `↑ ${max}`, partial && "?"].filter(Boolean).join(" "),
		description:
			[max > 0 && `Highest known count: ${max}`, partial && "Some repositories unavailable"]
				.filter(Boolean)
				.join(". ") || undefined,
	};
}

export function outgoingDetails(repositories: readonly WorkspaceOutgoingRepository[]) {
	const rows: { path: string; label: string }[] = [];
	const reasons = new Set<string>();
	for (const repo of repositories) {
		if (repo.status === "unavailable") {
			reasons.add(
				{
					broken_upstream: "Configured upstream unavailable",
					no_base: "No comparison base",
					unborn_head: "No commits on this branch",
					unavailable: "Repository unavailable",
				}[repo.reason],
			);
		} else if (repo.count > 0) {
			const base = {
				upstream: "upstream",
				"origin-head": "origin/HEAD",
				"origin-master": "origin/master",
				"origin-main": "origin/main",
			}[repo.base];
			rows.push({ path: repo.path, label: `${repo.count} ahead of ${base}` });
		}
	}
	if (reasons.size) return { rows, notice: `Incomplete counts: ${[...reasons].join("; ")}` };
	return {
		rows,
		notice: rows.length ? null : repositories.length ? "No outgoing commits" : "No participating repositories.",
	};
}

export function availabilityText(availability: ServerHubAvailability) {
	const status = { unknown: "Availability unknown", reachable: "Reachable", unavailable: "Unavailable" };
	return `${status[availability.status]}${availability.stale ? " · stale observation" : ""}`;
}

export function hubStatus(inspection: ReturnType<typeof useServerHubSelection>) {
	const snapshot = inspection.data;
	const servers = snapshot?.servers ?? [];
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

	return { message, detail, warning };
}
