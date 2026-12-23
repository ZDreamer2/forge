import type { ServerHubAvailability } from "@forge/api-contract";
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
