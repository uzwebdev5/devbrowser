import { contextBridge } from 'electron';
import type { PageApi, PageEventPayloads } from '../../shared/ipc/api';
import { PAGE_HOSTS, pageEventChannelSet } from '../../shared/ipc/channels';
import { call, subscribe } from './call';

/**
 * Preload of every tab view. Tabs show untrusted web content, so NOTHING is exposed unless this document is one
 * of our own internal pages (devbrowser://history|bookmarks|downloads|newtab|settings, top frame). Main additionally
 * checks the sender's URL host against the per-channel host allowlist on every call.
 */
// The preload tsconfig has no DOM lib; these are the only two browser globals used.
const g = globalThis as unknown as { window: { top: unknown }; location: { protocol: string; hostname: string } };

const isInternalPage = (() => {
  try {
    return g.window.top === g.window && g.location.protocol === 'devbrowser:' && (PAGE_HOSTS as readonly string[]).includes(g.location.hostname);
  } catch {
    return false;
  }
})();

if (isInternalPage) {
  const api: PageApi = {
    history: {
      search: (q) => call('history:search', q),
      delete: (id) => call('history:delete', { id }),
      clear: (range) => call('history:clear', { range }),
    },
    bookmarks: {
      list: () => call('bookmarks:list'),
      search: (text) => call('bookmarks:search', { text }),
      add: (b) => call('bookmarks:add', b),
      update: (b) => call('bookmarks:update', b),
      remove: (id) => call('bookmarks:remove', { id }),
      createFolder: (name, parentId) => call('bookmarks:createFolder', { name, ...(parentId !== undefined ? { parentId } : {}) }),
      renameFolder: (id, name) => call('bookmarks:renameFolder', { id, name }),
      moveFolder: (id, parentId) => call('bookmarks:moveFolder', { id, parentId }),
      removeFolder: (id) => call('bookmarks:removeFolder', { id }),
      import: (format) => call('bookmarks:import', { format }),
      export: (format) => call('bookmarks:export', { format }),
    },
    downloads: {
      list: () => call('downloads:list'),
      pause: (id) => call('downloads:pause', { id }),
      resume: (id) => call('downloads:resume', { id }),
      cancel: (id) => call('downloads:cancel', { id }),
      remove: (id) => call('downloads:remove', { id }),
      open: (id) => call('downloads:open', { id }),
      showInFolder: (id) => call('downloads:showInFolder', { id }),
      clearFinished: () => call('downloads:clearFinished'),
    },
    newtab: {
      get: () => call('newtab:get'),
      navigate: (input) => call('newtab:navigate', { input }),
      addSite: (title, url) => call('newtab:addSite', { title, url }),
      updateSite: (id, title, url) => call('newtab:updateSite', { id, title, url }),
      removeSite: (id) => call('newtab:removeSite', { id }),
      chooseBackground: () => call('newtab:chooseBackground'),
      clearBackground: () => call('newtab:clearBackground'),
    },
    shield: {
      getSettings: () => call('shield:getSettings'),
      setEnabled: (enabled) => call('shield:setEnabled', { enabled }),
      setListEnabled: (id, enabled) => call('shield:setListEnabled', { id, enabled }),
      addList: (url, name) => call('shield:addList', { url, ...(name !== undefined ? { name } : {}) }),
      removeList: (id) => call('shield:removeList', { id }),
      rollbackList: (id) => call('shield:rollbackList', { id }),
      updateNow: () => call('shield:updateNow'),
      setCustomRules: (text) => call('shield:setCustomRules', { text }),
      removeAllowlisted: (host) => call('shield:removeAllowlisted', { host }),
    },
    privacy: {
      get: () => call('privacy:get'),
      set: (patch) => call('privacy:set', patch),
      clearData: (req) => call('privacy:clearData', req),
    },
    permissions: {
      list: () => call('permissions:list'),
      revoke: (origin, permission) => call('permissions:revoke', { origin, permission }),
      revokeOrigin: (origin) => call('permissions:revokeOrigin', { origin }),
      clearAll: () => call('permissions:clearAll'),
    },
    on<E extends keyof PageEventPayloads>(event: E, callback: (payload: PageEventPayloads[E]) => void): () => void {
      return subscribe(pageEventChannelSet, event, callback);
    },
  };
  contextBridge.exposeInMainWorld('devbrowserPage', api);
}
