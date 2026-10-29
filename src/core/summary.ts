import type { Snapshot } from './model';

/** What applying a desired state to this browser would do. */
export interface IncomingSummary {
  openTabs: number;
  /** tabs closed one by one (not as part of a whole window) */
  closeTabs: number;
  closeWindows: number;
  openWindows: number;
  navigateTabs: number;
  /** moved, pinned/unpinned, or regrouped */
  rearrangeTabs: number;
  groupChanges: number;
}

/** What this device would publish compared to its last publish. */
export interface OutgoingSummary {
  newTabs: number;
  closedTabs: number;
  changedTabs: number;
  groupChanges: number;
}

export function summarizeIncoming(actual: Snapshot, desired: Snapshot, presentAnywhere: Set<string>): IncomingSummary {
  const s: IncomingSummary = {
    openTabs: 0,
    closeTabs: 0,
    closeWindows: 0,
    openWindows: 0,
    navigateTabs: 0,
    rearrangeTabs: 0,
    groupChanges: 0,
  };
  for (const w of Object.keys(desired.w)) if (!actual.w[w] && !presentAnywhere.has(w)) s.openWindows++;
  const closingWindows = new Set(Object.keys(actual.w).filter((w) => !desired.w[w]));
  s.closeWindows = closingWindows.size;
  for (const [id, t] of Object.entries(desired.t)) {
    const a = actual.t[id];
    if (!a) {
      if (!presentAnywhere.has(id)) s.openTabs++;
      else s.rearrangeTabs++;
    } else {
      if (a.u !== t.u) s.navigateTabs++;
      if (a.w !== t.w || !!a.p !== !!t.p || a.g !== t.g) s.rearrangeTabs++;
    }
  }
  s.rearrangeTabs += movedWithinWindows(actual, desired);
  for (const [id, t] of Object.entries(actual.t)) {
    if (!desired.t[id] && !closingWindows.has(t.w)) s.closeTabs++;
  }
  for (const id of new Set([...Object.keys(actual.g), ...Object.keys(desired.g)])) {
    const a = actual.g[id];
    const d = desired.g[id];
    if (!a || !d || a.ti !== d.ti || a.c !== d.c || !!a.cl !== !!d.cl) s.groupChanges++;
  }
  return s;
}

/**
 * Tabs that changed position relative to the others in their window. A tab
 * opening or closing shifts every later tab's index; that alone isn't a move.
 * Counted as the tabs outside the longest run already in the right order.
 */
function movedWithinWindows(actual: Snapshot, desired: Snapshot): number {
  let moved = 0;
  for (const w of Object.keys(desired.w)) {
    const stays = (id: string) => actual.t[id]?.w === w && desired.t[id]?.w === w;
    const target = new Map(
      Object.keys(desired.t)
        .filter(stays)
        .sort((a, b) => desired.t[a].o - desired.t[b].o)
        .map((id, i) => [id, i]),
    );
    const seq = Object.keys(actual.t)
      .filter(stays)
      .sort((a, b) => actual.t[a].o - actual.t[b].o)
      .map((id) => target.get(id)!);
    moved += seq.length - longestIncreasingRun(seq);
  }
  return moved;
}

function longestIncreasingRun(seq: number[]): number {
  const tails: number[] = [];
  for (const x of seq) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
}

export function summarizeOutgoing(published: Snapshot, now: Snapshot): OutgoingSummary {
  const s: OutgoingSummary = { newTabs: 0, closedTabs: 0, changedTabs: 0, groupChanges: 0 };
  for (const [id, t] of Object.entries(now.t)) {
    const p = published.t[id];
    if (!p) s.newTabs++;
    else if (p.u !== t.u || p.w !== t.w || !!p.p !== !!t.p || p.g !== t.g) s.changedTabs++;
  }
  s.changedTabs += movedWithinWindows(published, now);
  for (const id of Object.keys(published.t)) if (!now.t[id]) s.closedTabs++;
  for (const id of new Set([...Object.keys(published.g), ...Object.keys(now.g)])) {
    const a = published.g[id];
    const b = now.g[id];
    if (!a || !b || a.ti !== b.ti || a.c !== b.c || !!a.cl !== !!b.cl) s.groupChanges++;
  }
  return s;
}

export function isEmptyIncoming(s: IncomingSummary): boolean {
  return Object.values(s).every((n) => n === 0);
}

export function isEmptyOutgoing(s: OutgoingSummary): boolean {
  return Object.values(s).every((n) => n === 0);
}

/** Number of tabs that would close, counting a whole window as one. */
export function closeCount(s: IncomingSummary): number {
  return s.closeTabs + s.closeWindows;
}
