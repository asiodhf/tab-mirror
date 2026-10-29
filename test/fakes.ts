import type { GroupColor } from '../src/core/model';
import type { BrowserApi, KV, RawGroup, RawTab, RawWindow, SyncKV } from '../src/core/platform';

interface FTab {
  id: number;
  windowId: number;
  url: string;
  title: string;
  pinned: boolean;
  groupId: number;
  active: boolean;
  discarded: boolean;
}

/**
 * An in-memory browser with the Chrome behaviors the engine relies on:
 * pinned tabs stay first, empty groups disappear, a window closes with its
 * last tab, and grouping pulls tabs next to each other.
 */
export class FakeBrowser implements BrowserApi {
  private nextId = 1;
  windows = new Map<number, { id: number; focused: boolean; order: number[] }>();
  tabs = new Map<number, FTab>();
  groups = new Map<number, RawGroup>();
  /** every tab ever closed, newest last (what Ctrl+Shift+T would reopen) */
  recentlyClosed: string[] = [];

  // --- user-style helpers ---

  open(url: string, windowId?: number): number {
    const w = windowId ?? [...this.windows.keys()][0];
    return this.addTab(w, url, undefined, false);
  }

  newWindow(...urls: string[]): number {
    const id = this.nextId++;
    this.windows.set(id, { id, focused: false, order: [] });
    for (const u of urls) this.addTab(id, u, undefined, false);
    return id;
  }

  close(tabId: number): void {
    this.removeTab(tabId, true);
  }

  /** Simulates quitting and relaunching Chrome: every id changes. */
  restart(restoreSession: boolean): void {
    const saved = [...this.windows.values()].map((w) =>
      w.order.map((id) => {
        const t = this.tabs.get(id)!;
        const g = t.groupId >= 0 ? this.groups.get(t.groupId)! : undefined;
        return { url: t.url, pinned: t.pinned, group: g && { title: g.title, color: g.color } };
      }),
    );
    this.windows.clear();
    this.tabs.clear();
    this.groups.clear();
    if (!restoreSession) {
      this.newWindow('chrome://newtab/');
      return;
    }
    for (const tabs of saved) {
      const w = this.newWindow();
      const made = new Map<string, number>();
      for (const t of tabs) {
        const id = this.addTab(w, t.url, undefined, t.pinned);
        if (t.group) {
          const key = t.group.title + t.group.color;
          const gid = made.get(key);
          made.set(key, this.groupNow([id], gid !== undefined ? { groupId: gid } : { windowId: w }));
          this.groups.get(made.get(key)!)!.title = t.group.title;
          this.groups.get(made.get(key)!)!.color = t.group.color;
        }
      }
    }
  }

  /** Window layouts in a device-independent form, for comparing browsers. */
  layout(): string[][] {
    return [...this.windows.values()]
      .map((w) =>
        w.order
          .map((id) => this.tabs.get(id)!)
          .filter((t) => !t.url.startsWith('chrome://newtab'))
          .map((t) => {
            const g = t.groupId >= 0 ? this.groups.get(t.groupId) : undefined;
            return `${t.pinned ? '📌' : ''}${t.url}${g ? ` [${g.title}:${g.color}${g.collapsed ? ':c' : ''}]` : ''}`;
          }),
      )
      .filter((w) => w.length)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }

  // --- BrowserApi ---

  async getWindows(): Promise<RawWindow[]> {
    return [...this.windows.keys()].map((id) => this.rawWindow(id)!);
  }

  async getWindow(id: number): Promise<RawWindow | undefined> {
    return this.rawWindow(id);
  }

  async getGroups(): Promise<RawGroup[]> {
    return [...this.groups.values()].map((g) => ({ ...g }));
  }

  async createWindow(url: string | undefined) {
    const windowId = this.newWindow();
    const tabId = this.addTab(windowId, url ?? 'chrome://newtab/', undefined, false);
    this.tabs.get(tabId)!.active = true;
    return { windowId, tabId };
  }

  async createTab(opts: { windowId: number; url?: string; pinned?: boolean; index?: number }) {
    return this.addTab(opts.windowId, opts.url ?? 'chrome://newtab/', opts.index, !!opts.pinned);
  }

  async updateTab(id: number, props: { url?: string; pinned?: boolean }) {
    const t = this.tab(id);
    if (props.url !== undefined) {
      t.url = props.url;
      t.discarded = false;
    }
    if (props.pinned !== undefined && props.pinned !== t.pinned) {
      t.pinned = props.pinned;
      if (t.pinned) t.groupId = -1;
      const order = this.windows.get(t.windowId)!.order;
      order.splice(order.indexOf(id), 1);
      const pinnedCount = order.filter((x) => this.tabs.get(x)!.pinned).length;
      order.splice(pinnedCount, 0, id);
      this.cleanGroups();
    }
  }

  async moveTab(id: number, windowId: number, index: number) {
    const t = this.tab(id);
    const from = this.windows.get(t.windowId)!.order;
    from.splice(from.indexOf(id), 1);
    if (t.windowId !== windowId) {
      t.groupId = -1;
      if (!from.length) this.windows.delete(t.windowId);
    }
    t.windowId = windowId;
    const to = this.windows.get(windowId)!.order;
    const pinnedCount = to.filter((x) => this.tabs.get(x)!.pinned).length;
    let i = index < 0 ? to.length : Math.min(index, to.length);
    i = t.pinned ? Math.min(i, pinnedCount) : Math.max(i, pinnedCount);
    to.splice(i, 0, id);
    this.cleanGroups();
  }

  async removeTabs(ids: number[]) {
    for (const id of ids) this.removeTab(id, true);
  }

  async removeWindow(id: number) {
    for (const t of [...this.windows.get(id)!.order]) this.removeTab(t, true);
  }

  async discardTab(id: number) {
    const t = this.tab(id);
    if (t.active) throw new Error('Cannot discard the active tab');
    t.discarded = true;
    return id;
  }

  async groupTabs(tabIds: number[], target: { groupId: number } | { windowId: number }) {
    return this.groupNow(tabIds, target);
  }

  async ungroupTabs(tabIds: number[]) {
    for (const id of tabIds) this.tab(id).groupId = -1;
    this.cleanGroups();
  }

  async updateGroup(id: number, props: { title: string; color: GroupColor; collapsed: boolean }) {
    Object.assign(this.groups.get(id)!, props);
  }

  // --- internals ---

  private groupNow(tabIds: number[], target: { groupId: number } | { windowId: number }): number {
    let gid: number;
    let windowId: number;
    if ('groupId' in target) {
      gid = target.groupId;
      windowId = this.groups.get(gid)!.windowId;
    } else {
      gid = this.nextId++;
      windowId = target.windowId;
      this.groups.set(gid, { id: gid, windowId, title: '', color: 'grey', collapsed: false });
    }
    for (const id of tabIds) {
      if (this.tab(id).windowId !== windowId) throw new Error('Tabs must be in the group window');
    }
    // Like Chrome: new groups gather at the first selected tab, existing
    // groups grow at their end.
    const order = this.windows.get(windowId)!.order;
    const selected = new Set(tabIds);
    const members = order.filter((id) => this.tabs.get(id)!.groupId === gid && !selected.has(id));
    const pos = members.length
      ? order.indexOf(members[members.length - 1]) + 1
      : Math.min(...tabIds.map((id) => order.indexOf(id)));
    const at = order.slice(0, pos).filter((id) => !selected.has(id)).length;
    const rest = order.filter((id) => !selected.has(id));
    rest.splice(at, 0, ...tabIds);
    order.splice(0, order.length, ...rest);
    for (const id of tabIds) this.tab(id).groupId = gid;
    this.cleanGroups();
    return gid;
  }

  private addTab(windowId: number, url: string, index: number | undefined, pinned: boolean): number {
    const id = this.nextId++;
    this.tabs.set(id, { id, windowId, url, title: url, pinned, groupId: -1, active: false, discarded: false });
    const order = this.windows.get(windowId)!.order;
    if (!order.length) this.tabs.get(id)!.active = true;
    const pinnedCount = order.filter((x) => this.tabs.get(x)!.pinned).length;
    let i = index === undefined || index < 0 ? order.length : Math.min(index, order.length);
    i = pinned ? Math.min(i, pinnedCount) : Math.max(i, pinnedCount);
    order.splice(i, 0, id);
    return id;
  }

  private removeTab(id: number, remember: boolean) {
    const t = this.tab(id);
    if (remember) this.recentlyClosed.push(t.url);
    const order = this.windows.get(t.windowId)!.order;
    order.splice(order.indexOf(id), 1);
    this.tabs.delete(id);
    if (!order.length) this.windows.delete(t.windowId);
    this.cleanGroups();
  }

  private cleanGroups() {
    const used = new Set([...this.tabs.values()].map((t) => t.groupId));
    for (const id of this.groups.keys()) if (!used.has(id)) this.groups.delete(id);
  }

  private tab(id: number): FTab {
    const t = this.tabs.get(id);
    if (!t) throw new Error(`No tab with id: ${id}`);
    return t;
  }

  private rawWindow(id: number): RawWindow | undefined {
    const w = this.windows.get(id);
    if (!w) return undefined;
    const tabs: RawTab[] = w.order.map((tid, index) => {
      const t = this.tabs.get(tid)!;
      return {
        id: t.id,
        windowId: id,
        index,
        url: t.url,
        title: t.title,
        pinned: t.pinned,
        groupId: t.groupId,
        active: t.active,
      };
    });
    return { id, focused: w.focused, tabs };
  }
}

export class MemoryKV implements KV {
  data = new Map<string, unknown>();

  async get(keys: string[] | null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of this.data) if (!keys || keys.includes(k)) out[k] = structuredClone(v);
    return out;
  }

  async set(items: Record<string, unknown>) {
    for (const [k, v] of Object.entries(items)) {
      if (v === undefined) this.data.delete(k);
      else this.data.set(k, structuredClone(v));
    }
  }

  async remove(keys: string[]) {
    for (const k of keys) this.data.delete(k);
  }
}

/**
 * chrome.storage.sync across several devices. Each device has its own copy;
 * flush() delivers everything written since the last flush to every other
 * copy, like Google's sync servers would.
 */
export class SyncHub {
  private replicas: SyncReplica[] = [];

  replica(): SyncReplica {
    const r = new SyncReplica();
    this.replicas.push(r);
    return r;
  }

  flush(): void {
    for (const from of this.replicas) {
      for (const [k, v] of from.outbox) {
        for (const to of this.replicas) {
          if (to === from) continue;
          if (v === undefined) to.data.delete(k);
          else to.data.set(k, structuredClone(v));
        }
      }
      from.outbox.clear();
    }
  }
}

export class SyncReplica extends MemoryKV implements SyncKV {
  readonly quotaBytes = 102400;
  outbox = new Map<string, unknown>();

  override async set(items: Record<string, unknown>) {
    await super.set(items);
    for (const [k, v] of Object.entries(items)) this.outbox.set(k, structuredClone(v));
  }

  override async remove(keys: string[]) {
    await super.remove(keys);
    for (const k of keys) this.outbox.set(k, undefined);
  }

  async getBytesInUse() {
    let n = 0;
    for (const [k, v] of this.data) n += k.length + JSON.stringify(v).length;
    return n;
  }
}
