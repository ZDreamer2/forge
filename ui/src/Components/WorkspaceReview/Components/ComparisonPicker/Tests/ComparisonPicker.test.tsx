// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
it("touch opens the plan submenu without activating the default; selection and mouse primary activation remain explicit", async () => {
	const user = userEvent.setup();
	const onSelect = vi.fn();
	const path = "plans/42-Issue/10-Preview/ChunkPlan.md";
	render(
		<ForgeTheme env="test">
			<ComparisonPicker
				selection={{ kind: "working-changes" }}
				catalog={{
					status: "available",
					issue: { id: "42", forgeDirectory: "plans/42-Issue" },
					stale: false,
					entries: [{ planPath: path, chunkNumber: "10", name: "Preview" }],
					defaultPlanPath: path,
				}}
				failed={false}
				pending={false}
				onSelect={onSelect}
				onRetry={() => {}}
			/>
		</ForgeTheme>,
	);
	await user.click(screen.getByRole("button", { name: "Change comparison" }));
	const source = await screen.findByRole("menuitem", { name: "ChunkPlan" });

	await user.pointer([
		{ keys: "[TouchA>]", target: source },
		{ keys: "[/TouchA]", target: source },
	]);
	expect(onSelect).not.toHaveBeenCalled();
	expect(await screen.findByRole("menuitem", { name: `Chunk 10: Preview · ${path}` })).toBeVisible();
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: "Change comparison" }));
	await user.click(await screen.findByRole("menuitem", { name: "ChunkPlan" }));
	expect(onSelect).toHaveBeenCalledExactlyOnceWith({ kind: "chunk-plan", planPath: path });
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
				selection={{ kind: "working-changes" }}
				catalog={catalog}
				failed={failed}
				pending={false}
				onSelect={onSelect}
				onRetry={onRetry}
			/>
		</ForgeTheme>
	);
	const mounted = render(view(undefined, true));
	await user.click(screen.getByRole("button", { name: "Change comparison" }));
	const source = await screen.findByRole("menuitem", { name: "ChunkPlan" });
	await act(async () => source.focus());
	await user.keyboard("{ArrowRight}");
	expect(await screen.findByText("Could not load ChunkPlans.")).toBeVisible();
	expect(screen.queryByText("No ChunkPlans in the current issue")).not.toBeInTheDocument();
	await waitFor(() => expect(screen.getByRole("menuitem", { name: "Retry ChunkPlans" })).toHaveFocus());
	await user.keyboard("{Enter}");
	expect(onRetry).toHaveBeenCalledOnce();
	mounted.rerender(view(empty, false));
	expect(await screen.findByText("No ChunkPlans in the current issue")).toBeVisible();
	expect(screen.queryByText("Could not load ChunkPlans.")).not.toBeInTheDocument();
	const path = "plans/42-Issue/10-Preview/ChunkPlan.md";
	mounted.rerender(
		view({ ...empty, entries: [{ planPath: path, chunkNumber: "10", name: "Preview" }], defaultPlanPath: path }, true),
	);
	expect(await screen.findByText("Could not load ChunkPlans. Retained catalog is stale.")).toBeVisible();
	expect(screen.getByRole("menuitem", { name: `Chunk 10: Preview · ${path}` })).toBeVisible();
	expect(screen.queryByText("No ChunkPlans in the current issue")).not.toBeInTheDocument();
	mounted.rerender(view({ ...empty, status: "unavailable", issue: null, stale: true }, false));
	expect(await screen.findByText("Current issue unavailable")).toBeVisible();
	expect(screen.getByText(/Use Refresh workspace to reload local configuration/)).toBeVisible();
	expect(onSelect).not.toHaveBeenCalled();
});
