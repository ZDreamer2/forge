// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { expect, it, vi } from "vitest";
import { ForgeTheme } from "../../../../ForgeTheme/ForgeTheme";
import { ComparisonPicker } from "../ComparisonPicker";

createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});

const dialogs = {
	activeDialog: undefined,
	otherDialogOpen: false,
	reviewTriggerRef: null,
	onReview: () => {},
	onDialogChange: () => {},
};
it("offers the latest plan directly and resets All ChunkPlans after choosing another plan", async () => {
	const user = userEvent.setup();
	const onSelect = vi.fn();
	const latest = "plans/42-Issue/10-Preview/ChunkPlan.md";
	const earlier = "plans/42-Issue/09-First/ChunkPlan.md";
	render(
		<ForgeTheme env="test">
			<ComparisonPicker
				{...dialogs}
				selection={{ kind: "working-changes" }}
				catalog={{
					status: "available",
					issue: { id: "42", forgeDirectory: "plans/42-Issue" },
					stale: false,
					entries: [
						{ planPath: latest, chunkNumber: "10", name: "Preview" },
						{ planPath: earlier, chunkNumber: "09", name: "First" },
					],
					defaultPlanPath: latest,
				}}
				failed={false}
				pending={false}
				onSelect={onSelect}
				onRetry={() => {}}
			/>
		</ForgeTheme>,
	);
	expect(screen.getByRole("button", { name: "Changes", current: "page" })).toBeVisible();
	await user.click(screen.getByRole("button", { name: "ChunkPlan" }));
	expect(onSelect).toHaveBeenCalledExactlyOnceWith({ kind: "chunk-plan", planPath: latest });
	const more = screen.getByRole("button", { name: "More comparisons" });
	await user.click(more);
	await user.click(await screen.findByRole("button", { name: "All ChunkPlans", expanded: false }));
	expect(screen.getByRole("button", { name: "All ChunkPlans", expanded: true })).toBeVisible();
	await user.click(screen.getByRole("button", { name: `Chunk 09: First · ${earlier}` }));
	expect(onSelect).toHaveBeenLastCalledWith({ kind: "chunk-plan", planPath: earlier });
	await user.click(more);
	expect(await screen.findByRole("button", { name: "All ChunkPlans", expanded: false })).toBeVisible();
	expect(screen.queryByRole("button", { name: /Chunk 09/ })).not.toBeInTheDocument();
});

it("distinguishes failed reads from accepted empty results and marks retained catalogs stale", async () => {
	const user = userEvent.setup();
	const onRetry = vi.fn();
	const onSelect = vi.fn();
	const empty = {
		status: "available" as const,
		issue: { id: "42", forgeDirectory: "plans/42-Issue" },
		stale: false,
		entries: [],
		defaultPlanPath: null,
	};
	const view = (catalog: Parameters<typeof ComparisonPicker>[0]["catalog"], failed: boolean) => (
		<ForgeTheme env="test">
			<ComparisonPicker
				{...dialogs}
				selection={{ kind: "chunk-plan", planPath: "plans/41-Previous/02-Active/ChunkPlan.md" }}
				catalog={catalog}
				failed={failed}
				pending={false}
				onSelect={onSelect}
				onRetry={onRetry}
			/>
		</ForgeTheme>
	);
	const mounted = render(view(undefined, true));
	const shortcut = screen.getByRole("button", { name: "ChunkPlan", current: "page" });
	expect(shortcut).toBeDisabled();
	await user.click(screen.getByRole("button", { name: "More comparisons" }));
	await user.click(await screen.findByRole("button", { name: "All ChunkPlans" }));
	expect(await screen.findByText("Could not load ChunkPlans.")).toBeVisible();
	expect(screen.queryByText("No ChunkPlans in the current issue")).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Retry ChunkPlans" }));
	expect(onRetry).toHaveBeenCalledOnce();
	mounted.rerender(view(empty, false));
	expect(await screen.findByText("No ChunkPlans in the current issue")).toBeVisible();
	expect(screen.queryByText("Could not load ChunkPlans.")).not.toBeInTheDocument();
	const path = "plans/42-Issue/10-Preview/ChunkPlan.md";
	mounted.rerender(
		view({ ...empty, entries: [{ planPath: path, chunkNumber: "10", name: "Preview" }], defaultPlanPath: path }, true),
	);
	expect(shortcut).toBeEnabled();
	expect(shortcut).toHaveTextContent("(stale)");
	expect(shortcut.title).toMatch(/stale/i);
	expect(screen.getByTitle("plans/41-Previous/02-Active/ChunkPlan.md")).toHaveTextContent("41-Previous / 02-Active");
	expect(await screen.findByText("Could not load ChunkPlans. Retained catalog is stale.")).toBeVisible();
	expect(screen.getByRole("button", { name: `Chunk 10: Preview · ${path}` })).toBeVisible();
	expect(screen.queryByText("No ChunkPlans in the current issue")).not.toBeInTheDocument();
	mounted.rerender(view({ ...empty, status: "unavailable", issue: null, stale: true }, false));
	expect(await screen.findByText("Current issue unavailable")).toBeVisible();
	expect(screen.getByText(/Use Refresh workspace to reload local configuration/)).toBeVisible();
	expect(onSelect).not.toHaveBeenCalled();
});

it("keeps Issue first and independent of comparison status and catalog availability", () => {
	render(
		<ForgeTheme env="test">
			<ComparisonPicker
				{...dialogs}
				selection={{ kind: "issue", document: "spec" }}
				catalog={undefined}
				failed
				pending={false}
				pinChanged
				onSelect={() => {}}
				onRetry={() => {}}
			/>
		</ForgeTheme>,
	);
	const issue = screen.getByRole("button", { name: "Issue", current: "page" });
	expect(screen.getAllByRole("button")[0]).toBe(issue);
	expect(issue).toBeEnabled();
	expect(screen.getByRole("navigation", { name: "Workspace views" })).toHaveTextContent(
		/^IssueChunkPlanChangesMore ▾Review$/,
	);
	expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
});

it("disables Review during resume and More while another dialog is open", () => {
	const view = (resuming: boolean) => (
		<ForgeTheme env="test">
			<ComparisonPicker
				{...dialogs}
				resuming={resuming}
				otherDialogOpen={!resuming}
				selection={{ kind: "working-changes" }}
				catalog={undefined}
				failed={false}
				pending={false}
				onSelect={() => {}}
				onRetry={() => {}}
			/>
		</ForgeTheme>
	);
	const mounted = render(view(true));
	expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
	mounted.rerender(view(false));
	expect(screen.getByRole("button", { name: "More comparisons" })).toBeDisabled();
});
