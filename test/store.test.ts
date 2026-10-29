import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/core/model';
import { readDevices, writeDevice } from '../src/core/store';
import { SyncHub } from './fakes';

function bigSnapshot(tabs: number): Snapshot {
  const s: Snapshot = { w: { w1: {} }, g: {}, t: {} };
  for (let i = 0; i < tabs; i++) {
    s.t[`tab${i}`] = {
      w: 'w1',
      o: i,
      u: `https://example.com/some/long/path/${i}?q="quoted"&x=\\back`,
      ti: `标题 ${i} 🎉 "quotes" and more text to fill things out`,
    };
  }
  return s;
}

describe('storage', () => {
  it('round-trips a large snapshot within the per-item limit', async () => {
    const hub = new SyncHub();
    const kv = hub.replica();
    const snap = bigSnapshot(300);
    await writeDevice(kv, 'dev1', 'Windows', snap, 1);
    const [peer] = await readDevices(kv);
    expect(peer.snap).toEqual(snap);
    expect(peer.name).toBe('Windows');
    for (const [k, v] of kv.data) expect(k.length + JSON.stringify(v).length).toBeLessThan(8192);
  });

  it('removes leftover chunks when a snapshot shrinks', async () => {
    const hub = new SyncHub();
    const kv = hub.replica();
    await writeDevice(kv, 'dev1', 'Mac', bigSnapshot(200), 1);
    const before = kv.data.size;
    await writeDevice(kv, 'dev1', 'Mac', bigSnapshot(2), 2);
    expect(kv.data.size).toBeLessThan(before);
    expect((await readDevices(kv))[0].snap).toEqual(bigSnapshot(2));
  });

  it('ignores a device whose chunks have only partly arrived', async () => {
    const hub = new SyncHub();
    const kv = hub.replica();
    await writeDevice(kv, 'dev1', 'Mac', bigSnapshot(100), 1);
    kv.data.delete('d.dev1.1');
    expect(await readDevices(kv)).toEqual([]);
  });

  it('fits 40 tabs in a small share of the quota', async () => {
    const hub = new SyncHub();
    const kv = hub.replica();
    await writeDevice(kv, 'dev1', 'Mac', bigSnapshot(40), 1);
    expect(await kv.getBytesInUse()).toBeLessThan(kv.quotaBytes / 5);
  });
});
