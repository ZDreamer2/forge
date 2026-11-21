import type { ConfigurationReload } from "@forge/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { refreshServerHubSelection } from "../../Components/ServerSwitcher/ServerSwitcherApi";
import { refreshCurrentIssue } from "../CurrentIssueData/CurrentIssueData";

export function useReloadLocalConfiguration() {
	const client = useQueryClient();
	return useMutation({
		networkMode: "always",
		retry: false,
		mutationFn: async (): Promise<ConfigurationReload> => {
			const response = await fetch(new URL("/api/configuration/reload", window.location.href), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{}",
			});
			if (!response.ok) throw new Error(`Configuration reload failed (${response.status})`);
			return response.json();
		},
		// Partial concern rejection still accepts other settings. Reconcile every
		// consumer before completing, even if the initiating view has unmounted.
		onSuccess: async () => {
			await Promise.all([refreshCurrentIssue(client), refreshServerHubSelection(client)]);
		},
	});
}
