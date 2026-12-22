import type { ConfigurationReload } from "@forge/api-contract";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { refreshServerHubSelection } from "../../Components/WorkspaceSidebar/WorkspaceSidebarApi";
import { configurationMutations } from "../../Internal/configurationMutationKeys";
import { refreshChunkPlans } from "../ChunkPlansData/ChunkPlansData";
import { refreshCurrentIssue, useSelectCurrentIssue } from "../CurrentIssueData/CurrentIssueData";
import { refreshIssueDocuments } from "../IssueDocumentsData/IssueDocumentsData";

export function useLocalConfigurationActions() {
	const client = useQueryClient();
	const selection = useSelectCurrentIssue();
	const reload = useMutation({
		mutationKey: configurationMutations.reload.mutationKey,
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
			await Promise.allSettled([
				refreshChunkPlans(client, false),
				refreshCurrentIssue(client, false),
				refreshIssueDocuments(client),
				refreshServerHubSelection(client),
			]);
		},
		onError: async () => {
			await Promise.allSettled([
				refreshChunkPlans(client, true),
				refreshCurrentIssue(client, true),
				refreshIssueDocuments(client),
			]);
		},
	});
	const savingIssue = useIsMutating(configurationMutations.selectIssue) > 0;
	const reloading = useIsMutating(configurationMutations.reload) > 0;
	// Read admission from the cache, not a render snapshot. Each mutation is
	// pending there through acknowledgment handling, even after unmount.
	const busy = () => client.isMutating(configurationMutations.all) > 0;
	return {
		savingIssue,
		reloading,
		selectIssue: (forgeDirectory: string) => (busy() ? undefined : selection.mutateAsync({ forgeDirectory })),
		reload: () => (busy() ? undefined : reload.mutateAsync()),
	};
}
