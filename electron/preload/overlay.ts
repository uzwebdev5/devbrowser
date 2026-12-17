import { contextBridge } from 'electron';
import type { OverlayApi, SuggestState } from '../../shared/ipc/api';
import { overlayEventChannelSet } from '../../shared/ipc/channels';
import { call, subscribe } from './call';

const api: OverlayApi = {
  choose: (index) => call('suggest:choose', { index }),
  onState: (cb) => subscribe<SuggestState>(overlayEventChannelSet, 'suggest:state', cb),
};

contextBridge.exposeInMainWorld('devbrowserOverlay', api);
