const configurationMutationKey = ["local-configuration"] as const;

export const configurationMutations = {
	all: { mutationKey: configurationMutationKey },
	reload: { mutationKey: [...configurationMutationKey, "reload"], exact: true },
	selectIssue: { mutationKey: [...configurationMutationKey, "select-issue"], exact: true },
} as const;
