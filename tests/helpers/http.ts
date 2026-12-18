/** Test doubles for provider HTTP: build SSE responses and capture requests. No real network anywhere. */
export interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export function sseResponse(events: { event?: string; data: unknown }[] | string[], chunk = 7, status = 200): Response {
  const text = (events as unknown[])
    .map((e) => {
      if (typeof e === 'string') return `${e.split('\n').map((l) => `data: ${l}`).join('\n')}\n\n`;
      const ev = e as { event?: string; data: unknown };
      return `${ev.event ? `event: ${ev.event}\n` : ''}data: ${typeof ev.data === 'string' ? ev.data : JSON.stringify(ev.data)}\n\n`;
    })
    .join('');
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, i + chunk)); // tiny odd-sized chunks exercise the framing parser
      i += chunk;
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

export function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}

/** A stream that emits `first` and then waits until the request's signal aborts (then errors like fetch does). */
export function hangingSse(first: string, signal?: AbortSignal | null): Response {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctl = c;
      c.enqueue(new TextEncoder().encode(first));
    },
  });
  signal?.addEventListener('abort', () => {
    try {
      ctl.error(new DOMException('aborted', 'AbortError'));
    } catch {
      /* already closed */
    }
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export function recorder(handler: (req: Captured, init: RequestInit) => Response | Promise<Response>): { fetch: (url: string, init?: RequestInit) => Promise<Response>; calls: Captured[] } {
  const calls: Captured[] = [];
  return {
    calls,
    fetch: async (url: string, init: RequestInit = {}) => {
      const headers: Record<string, string> = {};
      new Headers(init.headers as HeadersInit | undefined).forEach((v, k) => (headers[k.toLowerCase()] = v));
      let body: unknown = init.body;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          /* keep raw */
        }
      }
      const cap = { url: String(url), method: (init.method ?? 'GET').toUpperCase(), headers, body };
      calls.push(cap);
      return handler(cap, init);
    },
  };
}
