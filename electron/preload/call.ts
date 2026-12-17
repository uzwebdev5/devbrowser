import { ipcRenderer } from 'electron';
import type { InvokeChannel } from '../../shared/ipc/channels';
import type { IpcResult } from '../../shared/ipc/contract';

/** One fixed channel per exposed method; main re-validates sender and payload on every call. */
export async function call<T>(channel: InvokeChannel, payload: object = {}): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, payload)) as IpcResult<T>;
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}

/** Subscribes to an allowlisted event; the IpcRendererEvent (which exposes the sender) never reaches the page. */
export function subscribe<P>(allowed: ReadonlySet<string>, event: string, callback: (payload: P) => void): () => void {
  if (!allowed.has(event)) throw new Error(`Unknown event channel: ${event}`);
  const listener = (_e: unknown, payload: P): void => callback(payload);
  ipcRenderer.on(event, listener);
  return () => {
    ipcRenderer.removeListener(event, listener);
  };
}
