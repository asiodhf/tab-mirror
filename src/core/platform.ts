/**
 * The small slice of Chrome the sync engine needs. The real implementation
 * lives in src/platform/chrome.ts; tests use test/fake-browser.ts.
 */

import type { GroupColor } from './model';

export interface RawTab {
  id: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  pinned: boolean;
  /** -1 when not in a group */
  groupId: number;
  active: boolean;
}

export interface RawWindow {
  id: number;
  focused: boolean;
  /** sorted by index */
  tabs: RawTab[];
}

export interface RawGroup {
  id: number;
  windowId: number;
  title: string;
  color: GroupColor;
  collapsed: boolean;
}

export interface BrowserApi {
  /** Normal, non-incognito windows with their tabs. */
  getWindows(): Promise<RawWindow[]>;
  getGroups(): Promise<RawGroup[]>;
  getWindow(id: number): Promise<RawWindow | undefined>;
  /** Opens an unfocused window; returns its id and the id of its first tab. */
  createWindow(url: string | undefined): Promise<{ windowId: number; tabId: number }>;
  createTab(opts: { windowId: number; url?: string; pinned?: boolean; index?: number }): Promise<number>;
  updateTab(id: number, props: { url?: string; pinned?: boolean }): Promise<void>;
  moveTab(id: number, windowId: number, index: number): Promise<void>;
  removeTabs(ids: number[]): Promise<void>;
  removeWindow(id: number): Promise<void>;
  /** Unload a background tab; returns its (possibly new) id. */
  discardTab(id: number): Promise<number>;
  /** Adds tabs to a group, creating one in `windowId` when groupId is omitted. */
  groupTabs(tabIds: number[], target: { groupId: number } | { windowId: number }): Promise<number>;
  ungroupTabs(tabIds: number[]): Promise<void>;
  updateGroup(id: number, props: { title: string; color: GroupColor; collapsed: boolean }): Promise<void>;
}

/** Promise-based key/value storage, shaped like chrome.storage areas. */
export interface KV {
  get(keys: string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

export interface SyncKV extends KV {
  getBytesInUse(): Promise<number>;
  readonly quotaBytes: number;
}
