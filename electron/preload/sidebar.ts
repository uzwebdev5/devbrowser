import { contextBridge } from 'electron';
import type { SidebarApi, SidebarEventPayloads } from '../../shared/ipc/api';
import { sidebarEventChannelSet } from '../../shared/ipc/channels';
import { call, subscribe } from './call';

/** DevAI sidebar bridge: fixed channels only; main checks the sender is this window's sidebar view on every call. */
const api: SidebarApi = {
  state: () => call('ai:state'),
  conversations: () => call('ai:conversations'),
  open: (id) => call('ai:open', { id }),
  delete: (id) => call('ai:delete', { id }),
  clear: (id) => call('ai:clear', { id }),
  send: (req) => call('ai:send', req),
  cancel: (requestId) => call('ai:cancel', { requestId }),
  retry: (conversationId) => call('ai:retry', { conversationId }),
  setProvider: (kind) => call('ai:setProvider', { kind }),
  setModel: (kind, model) => call('ai:setModel', { kind, model }),
  refreshModels: (kind) => call('ai:refreshModels', { kind }),
  openLink: (url) => call('ai:openLink', { url }),
  openSettings: () => call('ai:openSettings'),
  close: () => call('ai:closeSidebar'),
  pageInfo: () => call('ai:pageInfo'),
  copy: (text) => call('ai:copy', { text }),
  on<E extends keyof SidebarEventPayloads>(event: E, callback: (payload: SidebarEventPayloads[E]) => void): () => void {
    return subscribe(sidebarEventChannelSet, event, callback);
  },
};

contextBridge.exposeInMainWorld('devbrowserAi', api);
