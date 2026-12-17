/** Errors raised by the database layer. SQL text and driver messages never reach renderers. */
export class AppError extends Error {
  constructor(
    readonly code: 'DB' | 'CONFLICT' | 'NOT_FOUND' | 'INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function mapDbError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const code = (err as { code?: string }).code ?? '';
  if (code.startsWith('SQLITE_CONSTRAINT_UNIQUE') || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return new AppError('CONFLICT', 'Already exists');
  if (code.startsWith('SQLITE_CONSTRAINT')) return new AppError('INVALID', 'Constraint violated');
  return new AppError('DB', 'Database error');
}

/** Runs a repository operation and maps driver errors to AppError. */
export function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw mapDbError(err);
  }
}

/** Escapes `%`, `_` and the escape char for use in `LIKE ? ESCAPE '\'`. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
