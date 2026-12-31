// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { expect, it, vi } from "vitest";
import { ForgeTheme } from "../../../../ForgeTheme/ForgeTheme";
import { type ActiveReviewDraft, createWorkspaceReviewDrafts } from "../../../Lib/ReviewDraftData/ReviewDraftData";
import { WorkspaceNotices } from "../WorkspaceNotices";

createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
});

it("keeps unsaved changes visible across scopes but scopes load failures and dismissals to each occurrence", async () => {
	const user = userEvent.setup();
	function blocked(): never {
		throw new DOMException("Storage blocked");
	}
	const storage = {
		getItem: vi.fn<() => string | null>(blocked).mockReturnValueOnce(null),
		setItem: vi.fn(),
		removeItem: vi.fn(),
	};
	const drafts = createWorkspaceReviewDrafts(storage);
	const mr = drafts.mr({ kind: "gitlab-mr", repository: ".", iid: 42 });
	drafts.bind("/a");
	const view = (activeDraft: ActiveReviewDraft) => (
		<ForgeTheme env="test">
			<WorkspaceNotices
				drafts={drafts}
				activeDraft={activeDraft}
				reviewOpen={false}
				jumpError={undefined}
				copyError=""
				onDismissJump={() => {}}
				onDismissCopy={() => {}}
			/>
		</ForgeTheme>
	);
	const { rerender } = render(view(drafts.local));
	expect(screen.queryByRole("status")).toBeNull();
	rerender(view(mr));
	expect(screen.getByRole("status")).toHaveTextContent(/could not load/i);
	const dismiss = () => user.click(screen.getByRole("button", { name: "Dismiss draft warning" }));
	await dismiss();
	act(() => mr.setOverallMessage("in memory"));
	expect(screen.getByRole("status")).toHaveTextContent(/only in memory/i);
	rerender(view(drafts.local));
	expect(screen.getByRole("status")).toHaveTextContent("MR . !42");
	await dismiss();
	act(() => mr.setOverallMessage("still unsaved"));
	expect(screen.queryByRole("status")).toBeNull();
	storage.setItem.mockImplementationOnce(blocked);
	act(() => drafts.local.setOverallMessage("local"));
	rerender(view(mr));
	expect(screen.getByRole("status")).toHaveTextContent("Local");
	await dismiss();
	rerender(view(drafts.local));
	expect(screen.queryByRole("status")).toBeNull();
	act(() => drafts.local.setOverallMessage("saved"));
	storage.setItem.mockImplementationOnce(blocked);
	act(() => drafts.local.setOverallMessage("unsaved again"));
	expect(screen.getByRole("status")).toHaveTextContent("Local");
	act(() => drafts.bind("/b"));
	expect(screen.getByRole("status")).toHaveTextContent(/checkout changed/);
	await dismiss();
	rerender(view(mr));
	expect(screen.queryByRole("status")).toBeNull();
});
