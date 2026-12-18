import { AiError, ERROR_TEXT, errorFromStatus, networkError } from './errors';
import type { FetchLike } from './provider';

/** Reads a failed response into a normalized error. Auth failures never echo the body (it may contain key fragments). */
export async function httpError(res: Response): Promise<AiError> {
  if (res.status === 401 || res.status === 403) return errorFromStatus(res.status);
  let detail = '';
  try {
    const raw = (await res.text()).slice(0, 4000);
    const j = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message;
    if (typeof m === 'string') detail = m;
  } catch {
    /* non-JSON body: no detail */
  }
  return errorFromStatus(res.status, detail.replace(/\s+/g, ' ').slice(0, 300));
}

/** fetch() that maps transport failures and aborts onto normalized errors. */
export async function safeFetch(f: FetchLike, url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  try {
    const res = await f(url, { ...init, ...(signal ? { signal } : {}) });
    if (!res.ok) throw await httpError(res);
    return res;
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (signal?.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
    throw networkError(err);
  }
}
