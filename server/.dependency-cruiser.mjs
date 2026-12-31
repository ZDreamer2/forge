import { readdirSync } from "node:fs";
import base from "@zdreamer/forge-ts-service/dependency-cruiser";

// Each nested unit's private directory is protected independently, so tests keep
// parent vocabulary access without gaining sibling/uncle implementation access.
const nestedInternals = readdirSync("src", { recursive: true })
	.map((path) => `src/${path.replaceAll("\\", "/")}`)
	.filter((path) => /\/internal\/(?:sources\/)?[^/]+\/internal$/.test(path));
function literal(path) {
	return path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export default {
	...base,
	forbidden: [
		...base.forbidden.map((rule) => {
			if (rule.name === "not-to-foreign-internal") {
				return { ...rule, from: { path: "^(.+?)/(?:internal|tests)/|^(.+)/[^/]+\\.ts$" } };
			}
			if (rule.name === "not-to-nested-internal") {
				return {
					...rule,
					from: { path: "^(.+)/tests/|^(.+)/index\\.ts$|^(.+)/internal/[^/]+\\.ts$|^(.+)/[^/]+\\.ts$" },
				};
			}
			return rule;
		}),
		...nestedInternals.map((path) => ({
			name: `tests-respect-unit-boundary:${path}`,
			severity: "error",
			from: { path: "/tests/", pathNot: `^${literal(path.slice(0, -"/internal".length))}/` },
			to: { path: `^${literal(path)}/` },
		})),
		{
			name: "production-not-to-tests",
			severity: "error",
			from: { path: "^src/", pathNot: "/tests/" },
			to: { path: "/tests/" },
		},
		{
			name: "api-contract-is-independent",
			severity: "error",
			from: { path: "^src/components/api-contract/" },
			to: { pathNot: "^src/components/api-contract/" },
		},
		{
			name: "listed-component-edges-only",
			severity: "error",
			from: {
				path: "^src/components/([^/]+)/",
				pathNot:
					"^src/components/(workspace-repositories|workspace-tree|gitlab-access|gitlab-mr-review|comparison|tree-analysis|guide-extensions|http-api|server-hub|chunk-plans|issue-documents|workspace-summary)/",
			},
			to: { path: "^src/components/", pathNot: "^src/components/$1/" },
		},
		...Object.entries({
			"server-hub": ["configuration"],
			"chunk-plans": ["workspace-repositories"],
			"issue-documents": ["workspace-repositories"],
			"workspace-summary": ["workspace-repositories", "current-issue"],
			"workspace-repositories": ["workspace-config"],
			"workspace-tree": ["workspace-config"],
			"gitlab-access": ["workspace-repositories"],
			"gitlab-mr-review": ["gitlab-access", "workspace-repositories"],
			comparison: ["workspace-tree", "workspace-repositories", "workspace-config", "gitlab-access"],
			"tree-analysis": ["workspace-tree", "workspace-config"],
			"guide-extensions": ["workspace-config", "tree-analysis"],
			"http-api": [
				"tree-analysis",
				"comparison",
				"gitlab-mr-review",
				"workspace-tree",
				"workspace-repositories",
				"workspace-config",
				"api-contract",
				"configuration",
				"server-hub",
				"current-issue",
				"workspace-summary",
				"workspace-agents",
				"chunk-plans",
				"remote-window",
				"issue-documents",
			],
		}).map(([component, dependencies]) => ({
			name: `${component}-component-edges`,
			severity: "error",
			from: { path: `^src/components/${component}/` },
			to: { path: "^src/components/", pathNot: `^src/components/(${[component, ...dependencies].join("|")})/` },
		})),
		{
			name: "hono-confinement",
			severity: "error",
			from: {
				path: "^src/",
				pathNot:
					"^src/(app/(?:http\\.ts|tests/http\\.test\\.ts)|components/(http-api|ui-assets)/|lib/loopback-access/)",
			},
			to: { path: "(^|/)hono/" },
		},
		{
			name: "node-adapter-confinement",
			severity: "error",
			from: { path: "^src/", pathNot: "^src/app/(?:listener\\.ts|tests/listener\\.test\\.ts)$" },
			to: { path: "(^|/)@hono/node-server/" },
		},
		{
			name: "yaml-confinement",
			severity: "error",
			from: { path: "^src/", pathNot: "^src/components/(workspace-config|configuration)/" },
			to: { path: "(^|/)yaml/" },
		},
		{
			name: "http-configuration-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/configuration/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "hub-configuration-types-only",
			severity: "error",
			from: { path: "^src/components/server-hub/" },
			to: { path: "^src/components/configuration/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-issue-documents-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/issue-documents/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "workspace-summary-current-issue-types-only",
			severity: "error",
			from: { path: "^src/components/workspace-summary/" },
			to: { path: "^src/components/current-issue/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-gitlab-mr-review-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/gitlab-mr-review/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-workspace-agents-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/workspace-agents/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-workspace-summary-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/workspace-summary/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-catalog-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/chunk-plans/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-hub-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/server-hub/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "http-remote-window-types-only",
			severity: "error",
			from: { path: "^src/components/http-api/" },
			to: { path: "^src/components/remote-window/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "no-unlisted-third-party-runtime",
			severity: "error",
			from: { path: "^src/" },
			to: {
				dependencyTypes: ["npm", "npm-dev", "npm-optional", "npm-peer"],
				pathNot: "(^|/)(hono|@hono/node-server|yaml)/",
			},
		},
	],
};
