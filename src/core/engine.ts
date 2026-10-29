import { applyDesired, type TrashItem } from './apply';
import { associate, capture, emptyIdMap, type AppliedUrls, type IdMap } from './capture';
import { applyPeer, toShared, withMissingRestored } from './merge';
import { emptySnapshot, normalize, structuralKey, tabsOfWindow, newUid, type Snapshot, type Uid } from './model';
import type { BrowserApi, KV, SyncKV } from './platform';
import { readConfig, readDevices, removeDevice, writeConfig, writeDevice, type PeerState } from './store';
import {
  closeCount,
  isEmptyIncoming,
  isEmptyOutgoing,
  summarizeIncoming,
  summarizeOutgoing,
  type IncomingSummary,
  type OutgoingSummary,
} from './summary';

/** Closing more tabs than this in one sync waits for the user to confirm. */
export const MASS_CLOSE_LIMIT = 10;
/** chrome.storage.sync allows 120 writes a minute and 1800 an hour. */
const MIN_WRITE_GAP = 3000;
/** After Chrome starts, give session restore time to reopen windows. */
const STARTUP_SETTLE = 6000;
const TRASH_LIMIT = 50;

export interface EngineDeps {
  api: BrowserApi;
  sync: SyncKV;
  local: KV;
  session: KV;
  now(): number;
  /** "Windows", "Mac", … used to label this device for its peers */
  deviceName(): Promise<string>;
  setBadge?(text: string, color: string): void;
}

export interface Prefs {
  paused: boolean;
  autoUpdateOnResume: boolean;
}

export type PendingReason = 'resume' | 'first' | 'mass';

export interface Pending {
  reason: PendingReason;
  incoming: IncomingSummary;
  outgoing: OutgoingSummary;
  at: number;
}

export interface Status {
  lastSyncAt?: number;
  lastError?: string;
}

export type RunMode =
  /** triggered by tab or storage events; respects pause and safety checks */
  | 'auto'
  /** the user clicked Update: apply everything, including large closes */
  | 'apply';

export type RunResult = { status: 'paused' | 'waiting' | 'pending' | 'synced' };

export interface WindowView {
  uid: Uid;
  title: string;
  tabs: number;
  synced: boolean;
  focused: boolean;
}

export interface View {
  device: { id: string; name: string };
  prefs: Prefs;
  syncPinned: boolean;
  pending: Pending | null;
  status: Status;
  windows: WindowView[];
  peers: { id: string; name: string; at: number }[];
  trash: TrashItem[];
  quota: { used: number; total: number };
}

interface LocalState {
  dev?: string;
  name?: string;
  pub?: Snapshot;
  bases?: Record<string, Snapshot>;
  lastLocal?: Snapshot;
  excl?: Uid[];
  lo?: Uid[];
  prefs?: Prefs;
  pending?: Pending | null;
  trash?: TrashItem[];
  status?: Status;
}

interface SessionState {
  ids?: IdMap;
  applied?: AppliedUrls;
  urlHits?: Record<Uid, number[]>;
  booted?: boolean;
  startupAt?: number;
  lastWriteAt?: number;
}

const DEFAULT_PREFS: Prefs = { paused: false, autoUpdateOnResume: false };

export class Engine {
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private d: EngineDeps) {}

  /** Run `fn` after everything queued before it; nothing runs concurrently. */
  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  schedule(ms = 1500): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync('auto'), ms);
  }

  /** Queue a sync and record any error for the popup. */
  sync(mode: RunMode): Promise<RunResult | undefined> {
    return this.enqueue(async () => {
      try {
        const result = await this.run(mode);
        await this.patchStatus({ lastError: undefined });
        return result;
      } catch (e) {
        await this.patchStatus({ lastError: e instanceof Error ? e.message : String(e) });
        await this.refreshBadge();
        return undefined;
      }
    });
  }

  // --- the sync cycle -----------------------------------------------------

  private async run(mode: RunMode): Promise<RunResult> {
    const { api, sync, local, session } = this.d;
    const now = this.d.now();
    const st = (await local.get(null)) as LocalState;
    const prefs = { ...DEFAULT_PREFS, ...st.prefs };
    if (prefs.paused) {
      await this.refreshBadge();
      return { status: 'paused' };
    }

    const ses = (await session.get(null)) as SessionState;
    if (!ses.booted && ses.startupAt !== undefined && now - ses.startupAt < STARTUP_SETTLE) {
      this.schedule(STARTUP_SETTLE - (now - ses.startupAt) + 100);
      return { status: 'waiting' };
    }

    const dev = await this.deviceId(st);
    const cfg = await readConfig(sync);
    const peers = (await readDevices(sync)).filter((p) => p.id !== dev);
    const bases = st.bases ?? {};
    const applied = ses.applied ?? {};
    const urlHits = ses.urlHits ?? {};

    // Chrome ids change on restart; if we've lost our id map, rebuild it by
    // matching open tabs against what we last saw (or, on a brand-new
    // install, against what the other devices have).
    let raw = await api.getWindows();
    let groups = await api.getGroups();
    let ids = ses.ids ?? emptyIdMap();
    if (!Object.keys(ids.t).length) {
      const ref = st.lastLocal ?? unionOf(peers.map((p) => p.snap));
      ids = associate(raw, groups, ref);
    }
    let captured = capture(raw, groups, ids, applied);
    const present = new Set([...Object.keys(captured.chrome.t), ...Object.keys(captured.chrome.w)]);

    const settings = {
      syncPinned: cfg.syncPinned,
      excluded: new Set((st.excl ?? []).filter((w) => captured.chrome.w[w] !== undefined)),
      localOnly: new Set((st.lo ?? []).filter((t) => captured.chrome.t[t] !== undefined)),
    };
    const shared = toShared(captured.snap, settings);

    // Merge every peer's changes since we last looked.
    const startup = !ses.booted && !!st.pub;
    let desired = startup ? withMissingRestored(shared, st.pub!, present) : shared;
    for (const peer of peers) {
      const r = applyPeer(desired, bases[peer.id] ?? emptySnapshot(), peer.snap);
      desired = r.next;
      r.detach.w.forEach((w) => settings.excluded.add(w));
      r.detach.t.forEach((t) => settings.localOnly.add(t));
      r.reattach.w.forEach((w) => settings.excluded.delete(w));
      r.reattach.t.forEach((t) => settings.localOnly.delete(t));
    }
    desired = normalize(desired);
    const actual = toShared(captured.snap, settings);
    const incoming = summarizeIncoming(actual, desired, present);
    const outgoing = summarizeOutgoing(st.pub ?? emptySnapshot(), shared);

    // Safety checks that wait for the user to click Update.
    if (mode === 'auto') {
      let reason: PendingReason | undefined;
      if (st.pending?.reason === 'resume') reason = 'resume';
      else if (!st.pub && peers.length && !isEmptyIncoming(incoming)) reason = 'first';
      else if (closeCount(incoming) > MASS_CLOSE_LIMIT) reason = 'mass';
      if (reason && !(isEmptyIncoming(incoming) && isEmptyOutgoing(outgoing))) {
        const pending: Pending = { reason, incoming, outgoing, at: now };
        await local.set({ pending });
        await session.set({ ids, applied });
        await this.refreshBadge();
        return { status: 'pending' };
      }
    }

    await local.set({ excl: [...settings.excluded], lo: [...settings.localOnly] });

    if (!isEmptyIncoming(incoming)) {
      const closed = await applyDesired({ api, desired, actual, local: captured, raw, ids, applied, urlHits, now });
      if (closed.length) await local.set({ trash: [...closed, ...(st.trash ?? [])].slice(0, TRASH_LIMIT) });
      raw = await api.getWindows();
      groups = await api.getGroups();
      captured = capture(raw, groups, ids, applied);
    }
    for (const peer of peers) bases[peer.id] = peer.snap;

    // Publish what this browser now looks like.
    const out = toShared(captured.snap, settings);
    let pub = st.pub;
    let lastWriteAt = ses.lastWriteAt ?? 0;
    // No windows means Chrome is closing (or, on a Mac, every window was
    // closed); that's not a request to close the tabs everywhere else.
    if (raw.length && (!pub || structuralKey(out) !== structuralKey(pub))) {
      if (now - lastWriteAt < MIN_WRITE_GAP) {
        this.schedule(MIN_WRITE_GAP - (now - lastWriteAt) + 100);
      } else {
        await writeDevice(sync, dev, st.name ?? (await this.d.deviceName()), out, now);
        pub = out;
        lastWriteAt = now;
      }
    }

    await local.set({
      pub,
      bases,
      lastLocal: captured.snap,
      pending: null,
      status: { ...st.status, lastSyncAt: now },
    });
    await session.set({ ids, applied, urlHits, booted: true, lastWriteAt });
    await this.refreshBadge();
    return { status: 'synced' };
  }

  // --- events from the browser ---------------------------------------------

  /** Chrome just started: wait for session restore before the first sync. */
  async onStartup(): Promise<void> {
    await this.d.session.set({ startupAt: this.d.now(), booted: false });
    this.schedule(STARTUP_SETTLE);
  }

  /** A tab finished loading; remember where a peer-requested URL landed. */
  onTabLoaded(tabId: number, url: string): Promise<void> {
    return this.enqueue(async () => {
      const { applied = {} } = (await this.d.session.get(['applied'])) as SessionState;
      const a = applied[tabId];
      if (a && a.got === undefined) {
        a.got = url;
        await this.d.session.set({ applied });
      }
    });
  }

  /** Chrome swapped a tab for a new one (prerendering, discarding). */
  onTabReplaced(added: number, removed: number): Promise<void> {
    return this.enqueue(async () => {
      const { ids, applied = {} } = (await this.d.session.get(['ids', 'applied'])) as SessionState;
      if (!ids?.t[removed]) return;
      ids.t[added] = ids.t[removed];
      delete ids.t[removed];
      if (applied[removed]) applied[added] = applied[removed];
      delete applied[removed];
      await this.d.session.set({ ids, applied });
    });
  }

  /** Something changed in chrome.storage.sync. */
  onSyncChanged(keys: string[]): Promise<void> {
    return this.enqueue(async () => {
      const { dev } = (await this.d.local.get(['dev'])) as LocalState;
      if (keys.some((k) => k === 'cfg' || (k.startsWith('d.') && !k.startsWith(`d.${dev}.`)))) this.schedule(300);
    });
  }

  // --- popup actions -------------------------------------------------------

  setPaused(paused: boolean): Promise<void> {
    return this.enqueue(async () => {
      const prefs = await this.prefs();
      await this.d.local.set({ prefs: { ...prefs, paused } });
      if (paused) {
        await this.d.local.set({ pending: null });
      } else if (!prefs.autoUpdateOnResume) {
        // Hold everything until the user reviews and clicks Update.
        const pending: Pending = {
          reason: 'resume',
          incoming: summarizeIncoming(emptySnapshot(), emptySnapshot(), new Set()),
          outgoing: summarizeOutgoing(emptySnapshot(), emptySnapshot()),
          at: this.d.now(),
        };
        await this.d.local.set({ pending });
      }
      await this.refreshBadge();
    }).then(() => void this.sync('auto'));
  }

  setAutoUpdate(autoUpdateOnResume: boolean): Promise<void> {
    return this.enqueue(async () => {
      await this.d.local.set({ prefs: { ...(await this.prefs()), autoUpdateOnResume } });
    });
  }

  setSyncPinned(syncPinned: boolean): Promise<void> {
    return this.enqueue(async () => {
      await writeConfig(this.d.sync, { ...(await readConfig(this.d.sync)), syncPinned });
    }).then(() => void this.sync('auto'));
  }

  setWindowSynced(uid: Uid, synced: boolean): Promise<void> {
    return this.enqueue(async () => {
      const { excl = [] } = (await this.d.local.get(['excl'])) as LocalState;
      const next = new Set(excl);
      if (synced) next.delete(uid);
      else next.add(uid);
      await this.d.local.set({ excl: [...next] });
    }).then(() => void this.sync('auto'));
  }

  /** Apply a pending update, including any large close it holds. */
  update(): Promise<RunResult | undefined> {
    return this.sync('apply');
  }

  /** Reopen one closed tab (by index), or every tab from the same sync. */
  restoreFromTrash(index: number, wholeBatch: boolean): Promise<void> {
    return this.enqueue(async () => {
      const { trash = [] } = (await this.d.local.get(['trash'])) as LocalState;
      const item = trash[index];
      if (!item) return;
      const pick = wholeBatch ? trash.filter((t) => t.b === item.b) : [item];
      const windows = await this.d.api.getWindows();
      const target = windows.find((w) => w.focused) ?? windows[0];
      if (target) for (const t of pick) await this.d.api.createTab({ windowId: target.id, url: t.u });
      else await this.d.api.createWindow(pick[0].u);
      await this.d.local.set({ trash: trash.filter((t) => !pick.includes(t)) });
    }).then(() => this.schedule(500));
  }

  forgetDevice(id: string): Promise<void> {
    return this.enqueue(async () => {
      await removeDevice(this.d.sync, id);
      const { bases = {} } = (await this.d.local.get(['bases'])) as LocalState;
      delete bases[id];
      await this.d.local.set({ bases });
    });
  }

  /** Everything the popup shows. */
  describe(): Promise<View> {
    return this.enqueue(async () => {
      const { local, sync, session, api } = this.d;
      const st = (await local.get(null)) as LocalState;
      const dev = await this.deviceId(st);
      const cfg = await readConfig(sync);
      const peers = await readDevices(sync);
      const { ids = emptyIdMap(), applied = {} } = (await session.get(['ids', 'applied'])) as SessionState;
      const raw = await api.getWindows();
      const captured = capture(raw, await api.getGroups(), structuredClone(ids), structuredClone(applied));
      const excl = new Set(st.excl ?? []);
      const windows: WindowView[] = [];
      for (const win of raw) {
        const uid = Object.entries(captured.chrome.w).find(([, id]) => id === win.id)?.[0];
        if (!uid || !captured.snap.w[uid]) continue;
        const tabs = tabsOfWindow(captured.snap, uid);
        const active = win.tabs.find((t) => t.active);
        windows.push({
          uid,
          title: active?.title || tabs[0]?.[1].ti || tabs[0]?.[1].u || 'Window',
          tabs: tabs.length,
          synced: !excl.has(uid),
          focused: win.focused,
        });
      }
      return {
        device: { id: dev, name: st.name ?? (await this.d.deviceName()) },
        prefs: { ...DEFAULT_PREFS, ...st.prefs },
        syncPinned: cfg.syncPinned,
        pending: st.pending ?? null,
        status: st.status ?? {},
        windows,
        peers: peers.filter((p) => p.id !== dev).map(({ id, name, at }) => ({ id, name, at })),
        trash: st.trash ?? [],
        quota: { used: await sync.getBytesInUse(), total: sync.quotaBytes },
      };
    });
  }

  // --- helpers -------------------------------------------------------------

  private async prefs(): Promise<Prefs> {
    const { prefs } = (await this.d.local.get(['prefs'])) as LocalState;
    return { ...DEFAULT_PREFS, ...prefs };
  }

  private async deviceId(st: LocalState): Promise<string> {
    if (st.dev) return st.dev;
    const dev = newUid();
    const name = await this.d.deviceName();
    await this.d.local.set({ dev, name });
    st.dev = dev;
    st.name = name;
    return dev;
  }

  private async patchStatus(patch: Partial<Status>): Promise<void> {
    const { status } = (await this.d.local.get(['status'])) as LocalState;
    await this.d.local.set({ status: { ...status, ...patch } });
  }

  private async refreshBadge(): Promise<void> {
    if (!this.d.setBadge) return;
    const st = (await this.d.local.get(['prefs', 'pending', 'status'])) as LocalState;
    if (st.prefs?.paused) this.d.setBadge('off', '#6b7280');
    else if (st.pending) this.d.setBadge('!', '#d97706');
    else if (st.status?.lastError) this.d.setBadge('err', '#dc2626');
    else this.d.setBadge('', '#000000');
  }
}

/** Combine several devices' snapshots into one reference for matching. */
function unionOf(snaps: Snapshot[]): Snapshot {
  const out = emptySnapshot();
  for (const s of snaps) {
    Object.assign(out.w, s.w);
    Object.assign(out.g, s.g);
    Object.assign(out.t, s.t);
  }
  return out;
}

export type { PeerState };
