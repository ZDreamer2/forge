import { Hono } from "hono";
import type { ConfigurationConcernReload, ConfigurationReload } from "../../api-contract/index.ts";
import type { ConfigurationReloadResult } from "../../configuration/index.ts";
import { readJsonBody } from "./json-body.ts";
import { apiError } from "./wire.ts";

export type ConfigurationRouteDeps = {
	reloadConfiguration: () => Promise<ConfigurationReloadResult>;
};

export function createConfigurationRoutes({ reloadConfiguration }: ConfigurationRouteDeps) {
	const routes = new Hono();
	routes.post("/configuration/reload", async (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) return context.json(apiError("invalid_request"), 400);
		const value: unknown = await readJsonBody(context.req.raw, 1024, JSON.parse);
		if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).length !== 0)
			return context.json(apiError("invalid_request"), 400);
		const result = await reloadConfiguration();
		const concern = (value: ConfigurationReloadResult["concerns"]["serverHubUrl"]): ConfigurationConcernReload => {
			const source = { scope: value.source.scope, path: value.source.path, provenance: value.source.provenance };
			return value.status === "accepted"
				? { status: "accepted", source, retainedPriorValue: false }
				: {
						status: "rejected",
						source,
						retainedPriorValue: value.retainedPriorValue,
						diagnostic: value.diagnostic.replace(/\p{Cc}/gu, " ").slice(0, 1600),
					};
		};
		const response: ConfigurationReload = {
			ok: result.ok,
			concerns: {
				serverHubUrl: concern(result.concerns.serverHubUrl),
				servers: concern(result.concerns.servers),
				currentIssue: concern(result.concerns.currentIssue),
			},
		};
		return context.json(response);
	});
	routes.all("/configuration/reload", (context) => {
		context.header("Allow", "POST");
		return context.json(apiError("method_not_allowed"), 405);
	});
	return routes;
}
