import { isSyncableUrl, newUid, normalize, tabsOfWindow, type Snapshot, type Uid } from './model';
import type { RawGroup, RawWindow } from './platform';

/** Chrome id (as a string key) -> uid, per kind. Kept in storage.session. */
export interface IdMap {
  t: Record<string, Uid>;
  w: Record<string, Uid>;
  g: Record<string, Uid>;
}

export function emptyIdMap(): IdMap {
  return { t: {}, w: {}, g: {} };
}

/**
 * URLs this device was told to load by a peer. Until the user navigates the
 * tab themselves, the requested URL is reported instead of wherever the site
 * redirected, so two devices can't bounce redirects back and forth.
 */
export type AppliedUrls = Record<string, { req: string; got?: string }>;

export interface Captured {
  /** Every syncable window, group and tab, before any sharing filters. */
  snap: Snapshot;
  /** uid -> Chrome id, per kind */
  chrome: { t: Record<Uid, number>; w: Record<Uid, number>; g: Record<Uid, number> };
  windowCount: number;
}

export function capture(
  windows: RawWindow[],
  groups: RawGroup[],
  ids: IdMap,
  applied: AppliedUrls,
): Captured {
  const snap: Snapshot = { w: {}, g: {}, t: {} };
  const chrome: Captured['chrome'] = { t: {}, w: {}, g: {} };
  const live = { t: new Set<string>(), w: new Set<string>(), g: new Set<string>() };

  const groupById = new Map(groups.map((g) => [g.id, g]));
  for (const win of windows) {
    const wuid = (ids.w[win.id] ??= newUid());
    live.w.add(String(win.id));
    chrome.w[wuid] = win.id;
    let order = 0;
    for (const tab of win.tabs) {
      const tuid = (ids.t[tab.id] ??= newUid());
      live.t.add(String(tab.id));
      let url = tab.url;
      const a = applied[tab.id];
      if (a) {
        if (a.got === undefined || a.got === url) url = a.req;
        else delete applied[tab.id];
      }
      if (!isSyncableUrl(url)) continue;
      chrome.t[tuid] = tab.id;
      snap.w[wuid] = {};
      const rec: Snapshot['t'][Uid] = { w: wuid, o: order++, u: url };
      if (tab.title && tab.title !== url) rec.ti = tab.title.slice(0, 80);
      if (tab.pinned) rec.p = true;
      const group = tab.groupId >= 0 ? groupById.get(tab.groupId) : undefined;
      if (group) {
        const guid = (ids.g[group.id] ??= newUid());
        live.g.add(String(group.id));
        chrome.g[guid] = group.id;
        rec.g = guid;
        snap.g[guid] = { w: wuid, ti: group.title, c: group.color };
        if (group.collapsed) snap.g[guid].cl = true;
      }
      snap.t[tuid] = rec;
    }
  }
  // Keep the id map from growing forever.
  for (const kind of ['t', 'w', 'g'] as const) {
    for (const key of Object.keys(ids[kind])) if (!live[kind].has(key)) delete ids[kind][key];
  }
  for (const key of Object.keys(applied)) if (!live.t.has(key)) delete applied[key];

  return { snap: normalize(snap), chrome, windowCount: windows.length };
}

/**
 * Rebuild the Chrome id -> uid map after a restart (when every Chrome id has
 * changed) or on first install (to adopt tabs a peer already has), by
 * matching windows on shared URLs and tabs on URL in order.
 */
export function associate(windows: RawWindow[], groups: RawGroup[], ref: Snapshot): IdMap {
  const ids = emptyIdMap();
  const refWindows = Object.keys(ref.w).map((w) => ({ w, tabs: tabsOfWindow(ref, w) }));

  // Score each (local window, ref window) pair by how many URLs they share.
  const pairs: { win: RawWindow; ref: (typeof refWindows)[number]; score: number }[] = [];
  for (const win of windows) {
    const urls = countUrls(win.tabs.map((t) => t.url));
    for (const r of refWindows) {
      const refUrls = countUrls(r.tabs.map(([, t]) => t.u));
      let score = 0;
      for (const [u, n] of urls) score += Math.min(n, refUrls.get(u) ?? 0);
      if (score > 0) pairs.push({ win, ref: r, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedWin = new Set<number>();
  const usedRef = new Set<Uid>();
  for (const { win, ref: r } of pairs) {
    if (usedWin.has(win.id) || usedRef.has(r.w)) continue;
    usedWin.add(win.id);
    usedRef.add(r.w);
    ids.w[win.id] = r.w;

    const taken = new Set<Uid>();
    for (const tab of win.tabs) {
      const hit = r.tabs.find(([id, t]) => !taken.has(id) && t.u === tab.url);
      if (!hit) continue;
      taken.add(hit[0]);
      ids.t[tab.id] = hit[0];
    }

    // A local group takes the uid of the ref group most of its tabs map to.
    for (const group of groups.filter((g) => g.windowId === win.id)) {
      const votes = new Map<Uid, number>();
      for (const tab of win.tabs) {
        if (tab.groupId !== group.id) continue;
        const g = ids.t[tab.id] && ref.t[ids.t[tab.id]]?.g;
        if (g) votes.set(g, (votes.get(g) ?? 0) + 1);
      }
      const best = [...votes].sort((a, b) => b[1] - a[1])[0];
      if (best && !Object.values(ids.g).includes(best[0])) ids.g[group.id] = best[0];
    }
  }
  return ids;
}

function countUrls(urls: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const u of urls) if (isSyncableUrl(u)) m.set(u, (m.get(u) ?? 0) + 1);
  return m;
}
