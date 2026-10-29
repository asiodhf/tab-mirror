import type { BrowserApi, KV, RawTab, RawWindow, SyncKV } from '@/core/platform';

function toRawTab(t: chrome.tabs.Tab): RawTab {
  return {
    id: t.id!,
    windowId: t.windowId,
    index: t.index,
    url: t.url || t.pendingUrl || '',
    title: t.title ?? '',
    pinned: t.pinned,
    groupId: t.groupId ?? -1,
    active: t.active,
  };
}

function toRawWindow(w: chrome.windows.Window): RawWindow {
  return {
    id: w.id!,
    focused: w.focused,
    tabs: (w.tabs ?? []).filter((t) => t.id !== undefined).map(toRawTab).sort((a, b) => a.index - b.index),
  };
}

export const chromeApi: BrowserApi = {
  async getWindows() {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
    return windows.filter((w) => !w.incognito && w.id !== undefined).map(toRawWindow);
  },

  async getWindow(id) {
    try {
      const w = await chrome.windows.get(id, { populate: true });
      return w.type === 'normal' ? toRawWindow(w) : undefined;
    } catch {
      return undefined;
    }
  },

  async getGroups() {
    const windows = new Set((await chrome.windows.getAll({ windowTypes: ['normal'] })).filter((w) => !w.incognito).map((w) => w.id));
    return (await chrome.tabGroups.query({}))
      .filter((g) => windows.has(g.windowId))
      .map((g) => ({ id: g.id, windowId: g.windowId, title: g.title ?? '', color: g.color, collapsed: g.collapsed }));
  },

  async createWindow(url) {
    const w = await chrome.windows.create({ url, focused: false, type: 'normal' });
    return { windowId: w!.id!, tabId: w!.tabs![0].id! };
  },

  async createTab({ windowId, url, pinned, index }) {
    const t = await chrome.tabs.create({ windowId, url, pinned, index, active: false });
    return t.id!;
  },

  async updateTab(id, props) {
    await chrome.tabs.update(id, props);
  },

  async moveTab(id, windowId, index) {
    await chrome.tabs.move(id, { windowId, index });
  },

  async removeTabs(ids) {
    await chrome.tabs.remove(ids);
  },

  async removeWindow(id) {
    await chrome.windows.remove(id);
  },

  async discardTab(id) {
    const t = await chrome.tabs.discard(id);
    return t?.id ?? id;
  },

  async groupTabs(tabIds, target) {
    const [first, ...rest] = tabIds;
    const ids: [number, ...number[]] = [first, ...rest];
    return 'groupId' in target
      ? chrome.tabs.group({ tabIds: ids, groupId: target.groupId })
      : chrome.tabs.group({ tabIds: ids, createProperties: { windowId: target.windowId } });
  },

  async ungroupTabs(tabIds) {
    const [first, ...rest] = tabIds;
    await chrome.tabs.ungroup([first, ...rest]);
  },

  async updateGroup(id, props) {
    await chrome.tabGroups.update(id, props);
  },
};

function area(a: chrome.storage.StorageArea): KV {
  return {
    get: (keys) => a.get(keys),
    set: (items) => a.set(items),
    remove: (keys) => a.remove(keys),
  };
}

export const syncArea: SyncKV = {
  ...area(chrome.storage.sync),
  getBytesInUse: () => chrome.storage.sync.getBytesInUse(null),
  quotaBytes: chrome.storage.sync.QUOTA_BYTES,
};
export const localArea = area(chrome.storage.local);
export const sessionArea = area(chrome.storage.session);

export async function platformName(): Promise<string> {
  const { os } = await chrome.runtime.getPlatformInfo();
  return { win: 'Windows', mac: 'Mac', linux: 'Linux', cros: 'ChromeOS', android: 'Android' }[os as string] ?? os;
}
