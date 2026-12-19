import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Engine } from '../src/core/engine';
import { FakeBrowser, MemoryKV, SyncHub } from './fakes';

/** Two (or more) simulated computers sharing one Google account. */
function world() {
  const hub = new SyncHub();
  const clock = { t: 1_000_000 };
  const device = (name: string) => {
    const browser = new FakeBrowser();
    const sync = hub.replica();
    const local = new MemoryKV();
    const session = new MemoryKV();
    const engine = new Engine({ api: browser, sync, local, session, now: () => clock.t, deviceName: async () => name });
    return { name, browser, sync, local, session, engine };
  };
  type Device = ReturnType<typeof device>;

  /** Let every device sync a few rounds, delivering storage in between. */
  const settle = async (...devices: Device[]) => {
    for (let round = 0; round < 4; round++) {
      for (const d of devices) {
        clock.t += 5000;
        await d.engine.sync('auto');
        hub.flush();
      }
    }
  };

  /** Install on `a` first, then on `b` and accept b's first merge. */
  const link = async (a: Device, b: Device) => {
    await settle(a);
    clock.t += 5000;
    await b.engine.sync('auto');
    clock.t += 5000;
    await b.engine.update();
    hub.flush();
    await settle(a, b);
  };

  return { hub, clock, device, settle, link };
}

const pending = async (d: { local: MemoryKV }) => (await d.local.get(['pending'])).pending as
  | { reason: string; incoming: Record<string, number>; outgoing: Record<string, number> }
  | null
  | undefined;

beforeEach(() => {
  // schedule() timers must not fire between test steps.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mirroring', () => {
  it('opens tabs from the other computer and keeps them in step', async () => {
    const w = world();
    const win = w.device('Windows');
    const mac = w.device('Mac');
    const winWindow = win.browser.newWindow('https://a.com/', 'https://b.com/');
    mac.browser.newWindow('chrome://newtab/');
    await w.link(win, mac);
    expect(mac.browser.layout()).toEqual([['https://a.com/', 'https://b.com/']]);

    win.browser.open('https://c.com/', winWindow);
    await w.settle(win, mac);
    expect(mac.browser.layout()).toEqual(win.browser.layout());

    // and the other way
    const macWindow = [...mac.browser.windows.keys()].find((id) => mac.browser.windows.get(id)!.order.length > 1)!;
    mac.browser.open('https://d.com/', macWindow);
    await w.settle(win, mac);
    expect(win.browser.layout()).toEqual(mac.browser.layout());
    expect(win.browser.layout()[0]).toContain('https://d.com/');
  });

  it('opens synced tabs unloaded', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);
    const background = [...b.browser.tabs.values()].filter((t) => !t.active && t.url !== 'chrome://newtab/');
    expect(background.length).toBeGreaterThan(0);
    expect(background.every((t) => t.discarded)).toBe(true);
  });

  it('mirrors multiple windows one to one', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://school.edu/', 'https://docs.com/');
    a.browser.newWindow('https://work.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);
    expect(b.browser.layout()).toEqual([['https://school.edu/', 'https://docs.com/'], ['https://work.com/']]);
  });

  it('closes tabs on both, and they stay reopenable', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    const tabB = [...a.browser.tabs.values()].find((t) => t.url === 'https://b.com/')!;
    a.browser.close(tabB.id);
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['https://a.com/', 'https://c.com/']]);
    // Closed with chrome.tabs.remove, so it's in B's Recently Closed (Ctrl+Shift+T)
    expect(b.browser.recentlyClosed).toContain('https://b.com/');
    // and in the extension's own trash
    const { trash } = await b.local.get(['trash']);
    expect((trash as { u: string }[]).map((t) => t.u)).toContain('https://b.com/');

    // Ctrl+Shift+T on A reopens it, which syncs back as a new tab.
    a.browser.open('https://b.com/', [...a.browser.windows.keys()][0]);
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });

  it('closes a whole window as one Recently Closed entry', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://keep.com/');
    const doomed = a.browser.newWindow('https://x.com/', 'https://y.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);
    expect(b.browser.layout()).toHaveLength(2);

    await a.browser.removeWindow(doomed);
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['https://keep.com/']]);
  });

  it('syncs reordering and navigation', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const win = a.browser.newWindow('https://a.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    const c = [...a.browser.tabs.values()].find((t) => t.url === 'https://c.com/')!;
    await a.browser.moveTab(c.id, win, 0);
    const aTab = [...a.browser.tabs.values()].find((t) => t.url === 'https://a.com/')!;
    await a.browser.updateTab(aTab.id, { url: 'https://a.com/page2' });
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['https://c.com/', 'https://a.com/page2', 'https://b.com/']]);
  });

  it('merges changes made on both computers at the same time', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    a.browser.open('https://from-a.com/', [...a.browser.windows.keys()][0]);
    const bWin = [...b.browser.windows.keys()].find((id) => b.browser.layout().length && b.browser.windows.get(id)!.order.length)!;
    b.browser.open('https://from-b.com/', bWin);
    // Both sync before either sees the other's write.
    w.clock.t += 5000;
    await a.engine.sync('auto');
    w.clock.t += 5000;
    await b.engine.sync('auto');
    w.hub.flush();
    await w.settle(a, b);
    expect(a.browser.layout()).toEqual(b.browser.layout());
    expect(a.browser.layout().flat()).toEqual(expect.arrayContaining(['https://from-a.com/', 'https://from-b.com/']));
  });

  it('does not let a peer redirect bounce a URL back', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/', 'https://short.link/x');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    // B loads the tab and the site redirects it.
    const t = [...b.browser.tabs.values()].find((x) => x.url === 'https://short.link/x')!;
    t.url = 'https://long.example.com/article';
    await b.engine.onTabLoaded(t.id, t.url);
    await w.settle(a, b);
    expect(a.browser.layout()[0]).toContain('https://short.link/x');

    // A real navigation by the user afterwards does sync.
    t.url = 'https://elsewhere.com/';
    await w.settle(a, b);
    expect(a.browser.layout()[0]).toContain('https://elsewhere.com/');
  });
});

describe('groups and pinned tabs', () => {
  it('syncs tab groups, names, colors and collapsed state', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const win = a.browser.newWindow('https://a.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    const ids = a.browser.windows.get(win)!.order;
    const gid = await a.browser.groupTabs([ids[1], ids[2]], { windowId: win });
    await a.browser.updateGroup(gid, { title: 'Research', color: 'blue', collapsed: false });
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['https://a.com/', 'https://b.com/ [Research:blue]', 'https://c.com/ [Research:blue]']]);

    await a.browser.updateGroup(gid, { title: 'Reading', color: 'red', collapsed: true });
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual(a.browser.layout());

    await a.browser.ungroupTabs([ids[1]]);
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });

  it('reuses an open group with the same name instead of making a new one', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const win = a.browser.newWindow('https://a.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    const ids = a.browser.windows.get(win)!.order;
    const first = await a.browser.groupTabs([ids[1], ids[2]], { windowId: win });
    await a.browser.updateGroup(first, { title: 'CS373', color: 'blue', collapsed: false });
    await w.link(a, b);
    const before = [...b.browser.groups.keys()];
    expect(before).toHaveLength(1);

    // The same group gets a new identity on A, as when Chrome restarts and
    // the group can't be matched up again. Chrome saves every group it
    // creates, so a new group on B would show up as an extra saved group.
    await a.browser.ungroupTabs([ids[1], ids[2]]);
    const second = await a.browser.groupTabs([ids[1], ids[2]], { windowId: win });
    await a.browser.updateGroup(second, { title: 'CS373', color: 'blue', collapsed: false });
    await w.settle(a, b);

    expect(b.browser.layout()).toEqual(a.browser.layout());
    expect([...b.browser.groups.keys()]).toEqual(before);
  });

  it('syncs pinned tabs, and keeps them local when pinned sync is off', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://mail.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    const mail = [...a.browser.tabs.values()].find((t) => t.url === 'https://mail.com/')!;
    await a.browser.updateTab(mail.id, { pinned: true });
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['📌https://mail.com/', 'https://b.com/', 'https://c.com/']]);

    await a.engine.setSyncPinned(false);
    await w.settle(a, b);
    // B keeps its copy rather than closing it.
    expect(b.browser.layout()[0]).toContain('📌https://mail.com/');

    // New pinned tabs on A stay on A.
    const c = [...a.browser.tabs.values()].find((t) => t.url === 'https://c.com/')!;
    await a.browser.updateTab(c.id, { pinned: true });
    await w.settle(a, b);
    expect(b.browser.layout()[0]).toContain('https://c.com/');
    expect(b.browser.layout()[0]).not.toContain('📌https://c.com/');

    // Turning it back on shares them again without duplicates.
    await b.engine.setSyncPinned(true);
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });
});

describe('per-window sync', () => {
  it('leaves an excluded window alone on both computers', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://shared.com/');
    const priv = a.browser.newWindow('https://private.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);
    expect(b.browser.layout()).toHaveLength(2);

    const view = await a.engine.describe();
    const uid = view.windows.find((x) => x.title.includes('private'))!.uid;
    await a.engine.setWindowSynced(uid, false);
    await w.settle(a, b);
    // B keeps its copy...
    expect(b.browser.layout()).toEqual([['https://private.com/'], ['https://shared.com/']]);
    // ...but new tabs in that window stay on A.
    a.browser.open('https://private2.com/', priv);
    await w.settle(a, b);
    expect(b.browser.layout().flat()).not.toContain('https://private2.com/');
    // and B shows it as not synced
    const bView = await b.engine.describe();
    expect(bView.windows.find((x) => x.title.includes('private'))!.synced).toBe(false);
  });
});

describe('pause and update', () => {
  it('holds changes while paused and shows them before updating', async () => {
    const w = world();
    const a = w.device('Windows');
    const b = w.device('Mac');
    const win = a.browser.newWindow('https://a.com/', 'https://b.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);
    const before = a.browser.layout();

    await a.engine.setPaused(true);
    a.browser.open('https://new1.com/', win);
    a.browser.open('https://new2.com/', win);
    const bTab = [...b.browser.tabs.values()].find((t) => t.url === 'https://b.com/')!;
    b.browser.close(bTab.id);
    await w.settle(a, b);
    expect(b.browser.layout().flat()).not.toContain('https://new1.com/');
    expect(a.browser.layout().flat()).toContain('https://b.com/');

    await a.engine.setPaused(false);
    await w.settle(a, b);
    const p = await pending(a);
    expect(p?.reason).toBe('resume');
    expect(p?.incoming.closeTabs).toBe(1);
    expect(p?.outgoing.newTabs).toBe(2);
    expect(p?.incoming.rearrangeTabs).toBe(0);
    expect(p?.outgoing.changedTabs).toBe(0);
    // Nothing applied yet.
    expect(a.browser.layout()).toEqual([[...before[0], 'https://new1.com/', 'https://new2.com/']]);

    await a.engine.update();
    w.hub.flush();
    await w.settle(a, b);
    expect(await pending(a)).toBeNull();
    expect(a.browser.layout()).toEqual([['https://a.com/', 'https://new1.com/', 'https://new2.com/']]);
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });

  it('catches up automatically when auto-update is on', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const win = a.browser.newWindow('https://a.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    await a.engine.setAutoUpdate(true);
    await a.engine.setPaused(true);
    a.browser.open('https://new.com/', win);
    await a.engine.setPaused(false);
    w.hub.flush();
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['https://a.com/', 'https://new.com/']]);
  });

  it('asks before closing lots of tabs at once', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const urls = Array.from({ length: 14 }, (_, i) => `https://site${i}.com/`);
    a.browser.newWindow(...urls);
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    for (const t of [...a.browser.tabs.values()].slice(0, 12)) a.browser.close(t.id);
    await w.settle(a, b);
    expect((await pending(b))?.reason).toBe('mass');
    expect(b.browser.layout()[0]).toHaveLength(14);

    await b.engine.update();
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });

  it('asks before merging on a newly installed computer', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/');
    b.browser.newWindow('https://already-open.com/');
    await w.settle(a);
    await w.settle(b);
    expect((await pending(b))?.reason).toBe('first');
    expect(b.browser.layout()).toEqual([['https://already-open.com/']]);

    await b.engine.update();
    w.hub.flush();
    await w.settle(a, b);
    expect(a.browser.layout()).toEqual([['https://a.com/'], ['https://already-open.com/']]);
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });

  it('does not duplicate tabs both computers already have', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/', 'https://b.com/');
    b.browser.newWindow('https://a.com/', 'https://b.com/');
    await w.link(a, b);
    expect(a.browser.layout()).toEqual([['https://a.com/', 'https://b.com/']]);
    expect(b.browser.layout()).toEqual([['https://a.com/', 'https://b.com/']]);
  });
});

describe('restarts', () => {
  it('reopens everything when Chrome starts with a blank window', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    a.browser.newWindow('https://a.com/', 'https://b.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    a.browser.restart(false);
    await a.session.remove(['ids', 'applied', 'booted']);
    await a.engine.onStartup();
    w.clock.t += 7000;
    await w.settle(a, b);
    expect(a.browser.layout()).toEqual([['https://a.com/', 'https://b.com/']]);
    expect(b.browser.layout()).toEqual([['https://a.com/', 'https://b.com/']]);
  });

  it('matches restored tabs instead of duplicating them', async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const win = a.browser.newWindow('https://a.com/', 'https://b.com/', 'https://c.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);
    const ids = a.browser.windows.get(win)!.order;
    const gid = await a.browser.groupTabs([ids[1], ids[2]], { windowId: win });
    await a.browser.updateGroup(gid, { title: 'G', color: 'green', collapsed: false });
    await w.settle(a, b);

    a.browser.restart(true);
    await a.session.remove(['ids', 'applied', 'booted']);
    await a.engine.onStartup();
    w.clock.t += 7000;
    await w.settle(a, b);
    expect(a.browser.layout()).toEqual([['https://a.com/', 'https://b.com/ [G:green]', 'https://c.com/ [G:green]']]);
    expect(b.browser.layout()).toEqual(a.browser.layout());
  });

  it("doesn't close everything elsewhere when Chrome's last window closes", async () => {
    const w = world();
    const a = w.device('A');
    const b = w.device('B');
    const win = a.browser.newWindow('https://a.com/', 'https://b.com/');
    b.browser.newWindow('chrome://newtab/');
    await w.link(a, b);

    await a.browser.removeWindow(win);
    await w.settle(a, b);
    expect(b.browser.layout()).toEqual([['https://a.com/', 'https://b.com/']]);
  });
});
