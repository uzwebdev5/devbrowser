import { contextBridge } from 'electron';
import type { PanelApi } from '../../shared/ipc/api';
import { panelEventChannelSet } from '../../shared/ipc/channels';
import type { PanelState } from '../../shared/privacy/types';
import { call, subscribe } from './call';

const api: PanelApi = {
  action: (action) => call('panel:action', action),
  onState: (cb) => subscribe<PanelState | null>(panelEventChannelSet, 'panel:state', cb),
};

contextBridge.exposeInMainWorld('devbrowserPanel', api);
