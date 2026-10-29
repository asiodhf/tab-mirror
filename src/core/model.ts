/**
 * The shared description of a browser: windows, tab groups and tabs, each
 * keyed by a uid that is the same on every device. Field names are short
 * because snapshots live in chrome.storage.sync, which has a 100 KB quota.
 */

export type Uid = string;

export type GroupColor =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

export interface TabRec {
  /** window uid */
  w: Uid;
  /** order within the window (pinned tabs first) */
  o: number;
  /** url */
  u: string;
  /** title, informational only */
  ti?: string;
  /** pinned */
  p?: true;
  /** group uid */
  g?: Uid;
}

export interface GroupRec {
  /** window uid */
  w: Uid;
  /** title */
  ti: string;
  /** color */
  c: GroupColor;
  /** collapsed */
  cl?: true;
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface WinRec {}

export interface Snapshot {
  w: Record<Uid, WinRec>;
  g: Record<Uid, GroupRec>;
  t: Record<Uid, TabRec>;
  /**
   * Uids this device still has open but has stopped sharing (excluded
   * windows, pinned tabs while pinned sync is off). Peers keep their copies
   * instead of closing them.
   */
  x?: Uid[];
}

export type Kind = 'w' | 'g' | 't';
export const KINDS: Kind[] = ['w', 'g', 't'];

export const TAB_FIELDS = ['w', 'o', 'u', 'p', 'g'] as const;
export const GROUP_FIELDS = ['w', 'ti', 'c', 'cl'] as const;

export function emptySnapshot(): Snapshot {
  return { w: {}, g: {}, t: {} };
}

export function cloneSnapshot(s: Snapshot): Snapshot {
  return structuredClone(s);
}

/** Random 10-character id; plenty for one person's tabs. */
export function newUid(): Uid {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let s = '';
  for (const b of bytes) s += b.toString(36).padStart(2, '0');
  return s.slice(0, 10);
}

/** Tabs of a window in display order. */
export function tabsOfWindow(s: Snapshot, w: Uid): [Uid, TabRec][] {
  return Object.entries(s.t)
    .filter(([, t]) => t.w === w)
    .sort(([ia, a], [ib, b]) => a.o - b.o || (ia < ib ? -1 : ia > ib ? 1 : 0));
}

/**
 * Everything about a snapshot that should trigger a publish. Titles are left
 * out: they change constantly (unread counts) and peers can't apply them.
 */
export function structuralKey(s: Snapshot): string {
  const t = Object.keys(s.t)
    .sort()
    .map((id) => {
      const r = s.t[id];
      return [id, r.w, r.o, r.u, r.p ? 1 : 0, r.g ?? ''];
    });
  const g = Object.keys(s.g)
    .sort()
    .map((id) => [id, s.g[id].w, s.g[id].ti, s.g[id].c, s.g[id].cl ? 1 : 0]);
  return JSON.stringify([Object.keys(s.w).sort(), g, t, [...(s.x ?? [])].sort()]);
}

/**
 * Put a snapshot into canonical shape: drop dangling references, keep pinned
 * tabs first and group members contiguous, renumber order 0..n-1, and drop
 * groups and windows that no longer hold tabs.
 */
export function normalize(s: Snapshot): Snapshot {
  const out = cloneSnapshot(s);
  for (const [id, t] of Object.entries(out.t)) {
    if (!out.w[t.w]) {
      delete out.t[id];
      continue;
    }
    if (t.g && (t.p || !out.g[t.g] || out.g[t.g].w !== t.w)) delete t.g;
  }
  const usedGroups = new Set<Uid>();
  const usedWindows = new Set<Uid>();
  for (const w of Object.keys(out.w)) {
    const tabs = tabsOfWindow(out, w);
    const pinned = tabs.filter(([, t]) => t.p);
    const rest = tabs.filter(([, t]) => !t.p);
    const ordered: [Uid, TabRec][] = [...pinned];
    const emitted = new Set<Uid>();
    for (const entry of rest) {
      const [id, t] = entry;
      if (emitted.has(id)) continue;
      if (t.g) {
        // Pull the whole group in at the position of its first member.
        for (const other of rest) {
          if (other[1].g === t.g && !emitted.has(other[0])) {
            ordered.push(other);
            emitted.add(other[0]);
          }
        }
      } else {
        ordered.push(entry);
        emitted.add(id);
      }
    }
    ordered.forEach(([, t], i) => {
      t.o = i;
      if (t.g) usedGroups.add(t.g);
    });
    if (ordered.length) usedWindows.add(w);
  }
  for (const g of Object.keys(out.g)) if (!usedGroups.has(g)) delete out.g[g];
  for (const w of Object.keys(out.w)) if (!usedWindows.has(w)) delete out.w[w];
  return out;
}

/** True for pages that make sense to open on another computer. */
export function isSyncableUrl(url: string | undefined): url is string {
  if (!url) return false;
  if (/^https?:/.test(url)) return true;
  // Built-in pages like chrome://settings exist everywhere; the new tab page
  // is skipped so a fresh blank window isn't mirrored.
  return url.startsWith('chrome://') && !url.startsWith('chrome://newtab');
}
