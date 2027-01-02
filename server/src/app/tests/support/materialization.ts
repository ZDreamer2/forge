import type { DiscoveredComparison } from "../../../components/comparison/index.ts";

export const withMaterialized: DiscoveredComparison["withMaterialized"] = async function (
	this: DiscoveredComparison,
	options,
	use,
) {
	return use({
		...(await this.materialize(options)),
		synthetic: true,
		byteSize: async () => ({ kind: "unavailable", reason: "synthetic" }),
		readText: async () => ({ kind: "unavailable", reason: "synthetic" }),
	});
};
