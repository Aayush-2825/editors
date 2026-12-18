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

/** True when `error` is a PostgreSQL unique violation (23505), of one of `constraints` if given. */
export function isUniqueViolation(error: unknown, constraints?: readonly string[]): boolean {
  const pgError = ((error as { cause?: unknown })?.cause ?? error) as {
    code?: string;
    constraint?: string;
  };
  return pgError?.code === "23505" && (constraints?.includes(pgError.constraint ?? "") ?? true);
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

/** True when `error` is a foreign-key violation by a ledger row (every ledger FK is NO ACTION). */
export function isLedgerForeignKeyViolation(error: unknown): boolean {
  const pgError = ((error as { cause?: unknown })?.cause ?? error) as { code?: string; table?: string; constraint?: string };
  return (
    pgError?.code === "23503" &&
    (pgError.table === "editor_ledger_entries" || (pgError.constraint ?? "").startsWith("editor_ledger_entries_"))
  );
}

/**
 * `409 LEDGER_ENTRIES_EXIST`: ledger rows are permanent (Invariant 14), so what
 * they point at cannot be deleted. Archive it instead.
 */
export function ledgerEntriesExist(what: string): ApiHttpError {
  return new ApiHttpError(
    409,
    "LEDGER_ENTRIES_EXIST",
    `This ${what} has payout ledger entries, which are permanent, so it cannot be deleted. Archive it instead.`,
  );
}
