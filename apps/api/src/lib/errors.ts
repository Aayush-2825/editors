export class ApiHttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  /** Response headers that go with the error, such as `Retry-After`. */
  public readonly headers?: Record<string, string>;

  constructor(statusCode: number, code: string, message: string, headers?: Record<string, string>) {
    super(message);
    this.headers = headers;
    this.name = "ApiHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** True when `error` is a PostgreSQL foreign-key violation, of one of `constraints` if given. */
export function isForeignKeyViolation(error: unknown, constraints?: readonly string[]): boolean {
  // Drizzle wraps the driver error as `cause`.
  const pgError = ((error as { cause?: unknown })?.cause ?? error) as {
    code?: string;
    constraint?: string;
  };
  return pgError?.code === "23503" && (constraints?.includes(pgError.constraint ?? "") ?? true);
}
