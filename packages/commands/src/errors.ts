/** A row a review command needs is gone; the API answers 404. */
export class ReviewNotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;
  constructor(readonly resource: string) {
    super(`${resource} not found`);
    this.name = "ReviewNotFoundError";
  }
}
