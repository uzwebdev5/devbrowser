import { z } from 'zod';
import { AppError } from '../../../database/errors';
import { invokeChannelSet, type InvokeChannel } from '../../../shared/ipc/channels';
import { invokeSchemas, type InvokeRequest, type IpcError, type IpcResult } from '../../../shared/ipc/contract';

/** Minimal structural types so the registry can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcEventLike, payload: unknown) => unknown): void;
}
export interface IpcEventLike {
  sender: unknown;
  senderFrame?: unknown;
}

/** Thrown by handlers to return a typed error to the renderer. */
export class IpcHandlerError extends Error {
  constructor(
    readonly code: IpcError['code'],
    message: string,
  ) {
    super(message);
  }
}

export type Handler<C extends InvokeChannel> = (req: InvokeRequest<C>, event: IpcEventLike) => unknown | Promise<unknown>;

/**
 * Registers allowlisted, schema-validated handlers. Every call is checked:
 *   1. channel is in the contract (compile time: generic; runtime: set lookup)
 *   2. sender is allowed to use this channel (`isTrustedSender`: chrome UI, overlay, or an internal page host)
 *   3. payload passes the strict zod schema
 * Errors never leak stack traces to the renderer.
 */
export class IpcRegistry {
  private registered = new Set<string>();

  constructor(
    private readonly ipc: IpcMainLike,
    private readonly isTrustedSender: (event: IpcEventLike, channel: string) => boolean,
    private readonly log: (msg: string, err?: unknown) => void = () => {},
  ) {}

  handle<C extends InvokeChannel>(channel: C, handler: Handler<C>): void {
    if (!invokeChannelSet.has(channel)) throw new Error(`Channel not in contract: ${channel}`);
    if (this.registered.has(channel)) throw new Error(`Channel already registered: ${channel}`);
    this.registered.add(channel);
    const schema = invokeSchemas[channel] as z.ZodType;

    this.ipc.handle(channel, async (event, payload): Promise<IpcResult<unknown>> => {
      if (!this.isTrustedSender(event, channel)) {
        this.log(`rejected untrusted sender on ${channel}`);
        return { ok: false, error: { code: 'FORBIDDEN', message: 'Sender not allowed' } };
      }
      const parsed = schema.safeParse(payload ?? {});
      if (!parsed.success) {
        return { ok: false, error: { code: 'INVALID_ARGUMENT', message: parsed.error.issues[0]?.message ?? 'Invalid payload' } };
      }
      try {
        const data = await handler(parsed.data as InvokeRequest<C>, event);
        return { ok: true, data: data === undefined ? null : data };
      } catch (err) {
        if (err instanceof IpcHandlerError) return { ok: false, error: { code: err.code, message: err.message } };
        if (err instanceof AppError && err.code !== 'DB') {
          // Service-level errors carry user-safe messages written in our code (never SQL text).
          return { ok: false, error: { code: err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'INVALID_ARGUMENT', message: err.message } };
        }
        this.log(`handler failed on ${channel}`, err);
        return { ok: false, error: { code: 'INTERNAL', message: 'Internal error' } };
      }
    });
  }

  registeredChannels(): string[] {
    return [...this.registered];
  }
}
