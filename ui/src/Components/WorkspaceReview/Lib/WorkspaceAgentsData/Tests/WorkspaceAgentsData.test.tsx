// @vitest-environment jsdom
import type { CrossWorkspaceAgents, WorkspaceAgents } from "@forge/api-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import { sendWorkspaceAgentMessage, useLocalWorkspaceAgents, useWorkspaceAgents } from "../WorkspaceAgentsData";

const suite = createTestSuiteLifecycle({ beforeCancel: [() => cleanup()], runCleanup: (finish) => act(finish) });
const localUrl = "http://localhost/api/workspace/agents";
const crossUrl = "http://localhost/api/workspaces/agents";
const earlier = "2026-01-01T10:00:00Z";
const later = "2026-01-01T10:00:02Z";

function observation(coreId: string, observedAt: string): WorkspaceAgents {
	return { status: "available", coreId, observedAt, agents: [] };
}

function aggregate(current: WorkspaceAgents): CrossWorkspaceAgents {
	return {
		current,
		servers: [
			{ id: "self", name: "Self", url: "http://localhost", status: "available", observation: current, error: null },
		],
	};
}

function provider() {
	const client = suite.createQueryClient();
	return ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function mount() {
	return renderHook(() => ({ ...useWorkspaceAgents(), passive: useLocalWorkspaceAgents() }), { wrapper: provider() });
}

function passive(observation?: WorkspaceAgents, stale = false) {
	return { observation, pending: false, failed: !observation, stale };
}

const waiting = { observation: undefined, pending: true, failed: false, stale: false };

it("does not fetch or schedule polling for a standalone local reader", async () => {
	suite.createHttpScenario();
	await withPolling(async () => {
		const { result, unmount } = renderHook(useLocalWorkspaceAgents, { wrapper: provider() });
		await advance(10_000);
		expect(vi.getTimerCount()).toBe(0);
		expect(result.current).toStrictEqual(waiting);
		unmount();
	});
});

// Fake only TanStack Query's intervals; keep React and MSW scheduling real.
async function withPolling(run: (visible: (value: boolean) => void) => Promise<void>) {
	const visibility = vi.spyOn(document, "visibilityState", "get");
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	try {
		await run((value) => {
			visibility.mockReturnValue(value ? "visible" : "hidden");
			document.dispatchEvent(new Event("visibilitychange"));
		});
	} finally {
		vi.useRealTimers();
		visibility.mockRestore();
		document.dispatchEvent(new Event("visibilitychange"));
	}
}

function advance(ms: number) {
	return act(() => vi.advanceTimersByTimeAsync(ms));
}

it("polls local every 2s and peers every 5s only while visible, aborting both on unmount", async () => {
	const network = suite.createHttpScenario();
	const local = network.deferResponse();
	const cross = network.deferResponse();
	let localReads = 0;
	let crossReads = 0;
	const first = observation("first", earlier);
	const next = observation("next", later);
	network.use(
		http.get(localUrl, ({ request }) => {
			localReads++;
			if (localReads === 1) return Response.json(first);
			return localReads === 2 ? Response.json(next) : local.handle(request);
		}),
		http.get(crossUrl, ({ request }) => {
			crossReads++;
			return crossReads === 1 ? Response.json(aggregate(first)) : cross.handle(request);
		}),
	);
	await withPolling(async (visible) => {
		const { result, unmount } = mount();
		await vi.waitFor(() => {
			expect(result.current.current).toEqual(first);
			expect(result.current.servers).toEqual(aggregate(first).servers);
		});
		expect(result.current.passive).toStrictEqual(passive(first));
		expect(vi.getTimerCount()).toBe(2);
		visible(false);
		await advance(10_000);
		expect([localReads, crossReads]).toEqual([1, 1]);
		visible(true);
		await advance(1_500);
		expect([localReads, crossReads]).toEqual([1, 1]);
		await advance(500);
		await vi.waitFor(() => expect(result.current.current).toEqual(next));
		expect(result.current.passive).toStrictEqual(passive(next));
		await advance(2_000);
		await vi.waitFor(() => expect(local.request).toBeDefined());
		expect([localReads, crossReads]).toEqual([3, 1]);
		await advance(1_000);
		await vi.waitFor(() => expect(cross.request).toBeDefined());
		expect(local.request?.signal.aborted).toBe(false);
		expect(cross.request?.signal.aborted).toBe(false);
		unmount();
		expect(local.request?.signal.aborted).toBe(true);
		expect(cross.request?.signal.aborted).toBe(true);
		await advance(10_000);
		expect([localReads, crossReads]).toEqual([3, 2]);
	});
});

it.each([
	[earlier, later, "cross"],
	[later, earlier, "local"],
	[later, later, "local"],
	["invalid", later, "local"],
	[earlier, "invalid", "local"],
])("reconciles local %s with a late aggregate %s using %s", async (localAt, crossAt, source) => {
	const local = observation("local", localAt);
	const cross = aggregate(observation("cross", crossAt));
	const network = suite.createHttpScenario(http.get(localUrl, () => Response.json(local)));
	const delayed = network.deferResponse();
	network.use(http.get(crossUrl, ({ request }) => delayed.handle(request)));
	const { result } = mount();
	await waitFor(() => {
		expect(delayed.request).toBeDefined();
		expect(result.current.current).toEqual(local);
		expect(result.current.passive).toStrictEqual(passive(local));
		expect(result.current.crossPending).toBe(true);
	});
	await act(async () => delayed.release(Response.json(cross)));
	await waitFor(() => expect(result.current.crossPending).toBe(false));
	const expected = source === "local" ? local : cross.current;
	expect(result.current.current).toEqual(expected);
	expect(result.current.passive).toStrictEqual(passive(expected));
	expect(result.current.servers).toEqual(cross.servers);
});

it("waits for peers before declaring failure, recovers and retains stale observations", async () => {
	const failure = () => new Response(null, { status: 503 });
	const network = suite.createHttpScenario(http.get(localUrl, failure));
	const delayed = network.deferResponse();
	network.use(http.get(crossUrl, ({ request }) => delayed.handle(request)));
	await withPolling(async () => {
		const { result, unmount } = mount();
		expect(result.current.localPending).toBe(true);
		await vi.waitFor(() => {
			expect(delayed.request).toBeDefined();
			expect(result.current.localPending).toBe(false);
		});
		expect(result.current.crossPending).toBe(true);
		expect(result.current.notice).toBeNull();
		expect(result.current.passive).toStrictEqual(waiting);
		await act(async () => delayed.release(failure()));
		await vi.waitFor(() => expect(result.current.notice).toBe("Agent activity unavailable"));
		expect(result.current.current).toBeUndefined();
		expect(result.current.passive).toStrictEqual(passive());
		expect(result.current.servers).toBeUndefined();

		const local = observation("local", earlier);
		network.use(http.get(localUrl, () => Response.json(local), { once: true }));
		await advance(2_000);
		await vi.waitFor(() => expect(result.current.notice).toBe("Peer agents unavailable"));
		expect(result.current.current).toEqual(local);
		expect(result.current.passive).toStrictEqual(passive(local));
		await advance(2_000);
		await vi.waitFor(() => expect(result.current.notice).toBe("Agent activity may be stale"));
		expect(result.current.current).toEqual(local);
		expect(result.current.passive).toStrictEqual(passive(local, true));

		const cross = aggregate(observation("cross", later));
		network.use(http.get(crossUrl, () => Response.json(cross)));
		await advance(1_000);
		await vi.waitFor(() => expect(result.current.notice).toBeNull());
		expect(result.current.current).toEqual(cross.current);
		expect(result.current.servers).toEqual(cross.servers);
		expect(result.current.passive).toStrictEqual(passive(cross.current));
		network.use(http.get(crossUrl, failure));
		await advance(5_000);
		await vi.waitFor(() => expect(result.current.notice).toBe("Agent activity may be stale"));
		expect(result.current.current).toEqual(cross.current);
		expect(result.current.servers).toEqual(cross.servers);
		expect(result.current.passive).toStrictEqual(passive(cross.current, true));
		unmount();
	});
});

it("uses aggregate activity without a local observation and preserves a null hub list", async () => {
	const current = observation("cross", earlier);
	suite.createHttpScenario(
		http.get(localUrl, () => new Response(null, { status: 503 })),
		http.get(crossUrl, () => Response.json({ current, servers: null })),
	);
	const { result } = mount();
	await waitFor(() => {
		expect(result.current).toEqual({
			current,
			servers: null,
			localPending: false,
			crossPending: false,
			notice: null,
			passive: passive(current),
		});
	});
});

const input = { coreId: "core", address: "t1", text: "Review\n✓" };
const accepted = { status: "accepted", coreId: "core", address: "t1", tabName: "Fresh" };
const rejected = { status: "rejected", reason: "blocked", diagnostic: "Needs input" };
const uncertain = { status: "uncertain", diagnostic: "Delivery is uncertain. Check the terminal before resending." };

async function sendOnce(response: Response) {
	const posts: unknown[] = [];
	suite.createHttpScenario(
		http.post(`${localUrl}/send`, async ({ request }) => {
			posts.push({ contentType: request.headers.get("content-type"), body: await request.json() });
			return response;
		}),
	);
	const result = await sendWorkspaceAgentMessage(input);
	expect(posts).toEqual([{ contentType: "application/json", body: input }]);
	return result;
}

it.each([accepted, rejected, { status: "uncertain", diagnostic: "Check the terminal." }])(
	"returns confirmed $status results",
	async (result) => {
		expect(await sendOnce(Response.json(result))).toEqual(result);
	},
);

it.each([400, 403, 404, 405])(
	"classifies pre-dispatch HTTP %i without relying on a JSON diagnostic",
	async (status) => {
		const response =
			status === 400 ? Response.json({ error: "invalid_request" }, { status }) : new Response("Denied", { status });
		expect(await sendOnce(response)).toEqual({
			status: "rejected",
			reason: "refused",
			diagnostic: expect.stringContaining(String(status)),
		});
	},
);

it.each([
	["wrong core", () => Response.json({ ...accepted, coreId: "other" })],
	["wrong address", () => Response.json({ ...accepted, address: "t2" })],
	["blank name", () => Response.json({ ...accepted, tabName: " " })],
	["unknown reason", () => Response.json({ ...rejected, reason: "unknown" })],
	["blank diagnostic", () => Response.json({ ...rejected, diagnostic: " " })],
	["missing reason", () => Response.json({ status: "rejected", diagnostic: "No" })],
	["malformed JSON", () => new Response("{")],
	["unknown status", () => Response.json({ status: "ok" })],
	["server error", () => Response.json(rejected, { status: 503 })],
	["network error", () => Response.error()],
] as const)("treats %s as uncertain without retrying", async (_, respond) => {
	expect(await sendOnce(respond())).toEqual(uncertain);
});
