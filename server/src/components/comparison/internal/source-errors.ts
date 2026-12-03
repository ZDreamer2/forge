export class SourceForbiddenError extends Error {}
export class InvalidComparisonSelectionError extends Error {}
export class ComparisonUnavailableError extends Error {}
export class GitLabMrError extends ComparisonUnavailableError {
	readonly invalidatesPrevious: boolean;

	constructor(message: string, invalidatesPrevious = false) {
		super(message);
		this.invalidatesPrevious = invalidatesPrevious;
	}
}
