import type { AppliedUrls, Captured, IdMap } from './capture';
import { tabsOfWindow, type Snapshot, type Uid } from './model';
import type { BrowserApi, RawWindow } from './platform';

export interface TrashItem {
  u: string;
  ti?: string;
  at: number;
  /** tabs closed by the same sync share a batch id */
  b: number;
}

export interface ApplyContext {
  api: BrowserApi;
  /** the state to reach (normalized) */
  desired: Snapshot;
  /** what this device currently shares */
  actual: Snapshot;
  /** everything open locally, including tabs that aren't shared */
  local: Captured;
  raw: RawWindow[];
  ids: IdMap;
  applied: AppliedUrls;
  /** when a peer last changed each tab's URL; breaks redirect ping-pong */
  urlHits: Record<Uid, number[]>;
  now: number;
}

const URL_LOOP_WINDOW = 10 * 60_000;
const URL_LOOP_LIMIT = 4;

/** Make the browser match `desired`. Returns the tabs it closed. */
export async function applyDesired(ctx: ApplyContext): Promise<TrashItem[]> {
  const { api, desired, local, ids, applied } = ctx;
  const chrome = local.chrome;
  const full = local.snap;
  const created: number[] = [];

  const registerTab = (uid: Uid, id: number, url: string) => {
    chrome.t[uid] = id;
    ids.t[id] = uid;
    applied[id] = { req: url };
  };

  // 1. Windows that don't exist here yet, opened with their first tab.
  for (const w of Object.keys(desired.w)) {
    if (chrome.w[w] !== undefined) continue;
    const [first] = tabsOfWindow(desired, w);
    if (!first) continue;
    const [uid, t] = first;
    const made = await api.createWindow(t.u);
    chrome.w[w] = made.windowId;
    ids.w[made.windowId] = w;
    registerTab(uid, made.tabId, t.u);
    if (t.p) await api.updateTab(made.tabId, { pinned: true });
  }

  // 2. Open new tabs; move, navigate and (un)pin existing ones.
  for (const [uid, t] of Object.entries(desired.t)) {
    const windowId = chrome.w[t.w];
    const id = chrome.t[uid];
    if (id === undefined) {
      const newId = await api.createTab({ windowId, url: t.u, pinned: t.p });
      registerTab(uid, newId, t.u);
      created.push(newId);
      continue;
    }
    const cur = full.t[uid];
    if (!cur) continue;
    if (cur.w !== t.w) await api.moveTab(id, windowId, -1);
    if (cur.u !== t.u && allowUrlChange(ctx, uid)) {
      await api.updateTab(id, { url: t.u });
      applied[id] = { req: t.u };
    }
    if (!!cur.p !== !!t.p) await api.updateTab(id, { pinned: !!t.p });
  }

  // 3. Close what the peers closed.
  const trash = await closeRemoved(ctx);

  // 4. Unload new background tabs so a big sync doesn't load everything.
  for (const id of created) {
    try {
      const newId = await api.discardTab(id);
      if (newId !== id) {
        const uid = ids.t[id];
        delete ids.t[id];
        ids.t[newId] = uid;
        chrome.t[uid] = newId;
        applied[newId] = applied[id];
        delete applied[id];
      }
    } catch {
      // Active tabs and some pages can't be discarded; they just load.
    }
  }

  // 5. Groups and order.
  const ungroup = Object.entries(desired.t)
    .filter(([uid, t]) => !t.g && full.t[uid]?.g)
    .map(([uid]) => chrome.t[uid]);
  if (ungroup.length) await api.ungroupTabs(ungroup);

  for (const w of Object.keys(desired.w)) await arrangeWindow(ctx, w);
  await syncGroups(ctx);
  for (const w of Object.keys(desired.w)) await arrangeWindow(ctx, w);

  return trash;
}

function allowUrlChange(ctx: ApplyContext, uid: Uid): boolean {
  const hits = (ctx.urlHits[uid] ?? []).filter((at) => ctx.now - at < URL_LOOP_WINDOW);
  if (hits.length >= URL_LOOP_LIMIT) return false;
  hits.push(ctx.now);
  ctx.urlHits[uid] = hits;
  return true;
}

async function closeRemoved(ctx: ApplyContext): Promise<TrashItem[]> {
  const { api, desired, actual, local, raw } = ctx;
  const closing = new Set(
    Object.keys(actual.t)
      .filter((uid) => !desired.t[uid])
      .map((uid) => local.chrome.t[uid]),
  );
  if (!closing.size) return [];

  const trash: TrashItem[] = Object.keys(actual.t)
    .filter((uid) => !desired.t[uid])
    .map((uid) => ({ u: actual.t[uid].u, ti: actual.t[uid].ti, at: ctx.now, b: ctx.now }));

  let windowsLeft = (await api.getWindows()).length;
  for (const win of raw) {
    const mine = win.tabs.filter((t) => closing.has(t.id)).map((t) => t.id);
    if (!mine.length) continue;
    // Re-read: step 2 may have opened or moved tabs into this window.
    const whole = (await api.getWindow(win.id))?.tabs.length === mine.length;
    if (whole && windowsLeft > 1) {
      // One entry in Recently Closed, so Ctrl+Shift+T brings the whole window back.
      await api.removeWindow(win.id);
      windowsLeft--;
      continue;
    }
    if (whole) {
      // Never close the last window: on Windows that quits Chrome.
      await api.createTab({ windowId: win.id });
    }
    await api.removeTabs(mine);
  }
  return trash;
}

/** Put the shared tabs of a window in the desired order, leaving any
 * unshared tabs in their current slots. */
async function arrangeWindow(ctx: ApplyContext, w: Uid): Promise<void> {
  const { api, desired, local } = ctx;
  const windowId = local.chrome.w[w];
  const win = await api.getWindow(windowId);
  if (!win) return;
  const want = tabsOfWindow(desired, w)
    .map(([uid]) => local.chrome.t[uid])
    .filter((id) => id !== undefined);
  const wanted = new Set(want);
  const queue = [...want];
  const cur = win.tabs.map((t) => t.id);
  const target = cur.map((id) => (wanted.has(id) ? queue.shift()! : id));
  const sim = [...cur];
  for (let i = 0; i < target.length; i++) {
    if (sim[i] === target[i]) continue;
    const id = target[i];
    await api.moveTab(id, windowId, i);
    sim.splice(sim.indexOf(id), 1);
    sim.splice(i, 0, id);
  }
}

async function syncGroups(ctx: ApplyContext): Promise<void> {
  const { api, desired, local, ids } = ctx;
  const current = new Map((await api.getGroups()).map((g) => [g.id, g]));
  const windows = await api.getWindows();
  const groupOfTab = new Map(windows.flatMap((w) => w.tabs.map((t) => [t.id, t.groupId] as const)));
  // Chrome groups that no wanted group uses; they can be taken over instead
  // of creating a new group, since Chrome saves every group it creates.
  const claimed = new Set(
    Object.entries(local.chrome.g)
      .filter(([uid]) => desired.g[uid])
      .map(([, id]) => id),
  );

  for (const [gid, g] of Object.entries(desired.g)) {
    const windowId = local.chrome.w[g.w];
    const members = tabsOfWindow(desired, g.w)
      .filter(([, t]) => t.g === gid)
      .map(([uid]) => local.chrome.t[uid]);
    if (!members.length) continue;

    let chromeId = local.chrome.g[gid];
    if (chromeId === undefined || !current.has(chromeId)) {
      const spare = [...current.values()].find(
        (c) => c.windowId === windowId && c.title === g.ti && c.color === g.c && !claimed.has(c.id),
      );
      if (spare) {
        chromeId = spare.id;
        claimed.add(chromeId);
        local.chrome.g[gid] = chromeId;
        ids.g[chromeId] = gid;
      }
    }
    const existing = chromeId !== undefined ? current.get(chromeId) : undefined;
    if (existing && existing.windowId === windowId) {
      const missing = members.filter((id) => groupOfTab.get(id) !== chromeId);
      if (missing.length) await api.groupTabs(missing, { groupId: chromeId });
    } else {
      chromeId = await api.groupTabs(members, { windowId });
      local.chrome.g[gid] = chromeId;
      ids.g[chromeId] = gid;
    }
    const now = current.get(chromeId);
    if (!now || now.title !== g.ti || now.color !== g.c || now.collapsed !== !!g.cl) {
      await api.updateGroup(chromeId, { title: g.ti, color: g.c, collapsed: !!g.cl });
    }
  }
}
