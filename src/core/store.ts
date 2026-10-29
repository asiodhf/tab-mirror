import type { Snapshot } from './model';
import type { SyncKV } from './platform';

/**
 * Each device writes only its own keys in chrome.storage.sync, so two
 * devices writing at the same moment can never overwrite each other:
 *
 *   d.<device>.h   head: { n: chunk count, h: hash, at, name }
 *   d.<device>.0…  the snapshot JSON, split into chunks
 *   cfg            settings shared by all devices
 */

/** Chunk length. Stored values count after JSON escaping, which can double
 * the size in the worst case, and each item must stay under 8 KB. */
const CHUNK = 3800;

export interface DeviceHead {
  n: number;
  h: string;
  at: number;
  name: string;
}

export interface PeerState {
  id: string;
  name: string;
  at: number;
  snap: Snapshot;
}

export interface SharedConfig {
  syncPinned: boolean;
}

export const DEFAULT_CONFIG: SharedConfig = { syncPinned: true };

const headKey = (dev: string) => `d.${dev}.h`;
const chunkKey = (dev: string, i: number) => `d.${dev}.${i}`;

export function isDeviceKey(key: string): boolean {
  return key.startsWith('d.');
}

export function deviceOfKey(key: string): string | undefined {
  return isDeviceKey(key) ? key.split('.')[1] : undefined;
}

export async function writeDevice(kv: SyncKV, dev: string, name: string, snap: Snapshot, at: number): Promise<void> {
  const json = asciiJson(snap);
  const items: Record<string, unknown> = {};
  let n = 0;
  for (let i = 0; i < json.length; i += CHUNK) items[chunkKey(dev, n++)] = json.slice(i, i + CHUNK);
  const head: DeviceHead = { n, h: hash(json), at, name };
  items[headKey(dev)] = head;

  const prev = (await kv.get([headKey(dev)]))[headKey(dev)] as DeviceHead | undefined;
  await kv.set(items);
  if (prev && prev.n > n) {
    const stale: string[] = [];
    for (let i = n; i < prev.n; i++) stale.push(chunkKey(dev, i));
    await kv.remove(stale);
  }
}

/**
 * Read every device's latest snapshot. A device whose chunks haven't all
 * arrived yet (the hash doesn't match) is left out until they do.
 */
export async function readDevices(kv: SyncKV): Promise<PeerState[]> {
  const all = await kv.get(null);
  const out: PeerState[] = [];
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith('d.') || !key.endsWith('.h')) continue;
    const dev = key.slice(2, -2);
    const head = value as DeviceHead;
    let json = '';
    for (let i = 0; i < head.n; i++) json += (all[chunkKey(dev, i)] as string | undefined) ?? '';
    if (hash(json) !== head.h) continue;
    try {
      out.push({ id: dev, name: head.name, at: head.at, snap: JSON.parse(json) as Snapshot });
    } catch {
      // Half-written; picked up on the next change.
    }
  }
  return out;
}

export async function removeDevice(kv: SyncKV, dev: string): Promise<void> {
  const all = await kv.get(null);
  await kv.remove(Object.keys(all).filter((k) => deviceOfKey(k) === dev));
}

export async function readConfig(kv: SyncKV): Promise<SharedConfig> {
  const { cfg } = await kv.get(['cfg']);
  return { ...DEFAULT_CONFIG, ...(cfg as Partial<SharedConfig> | undefined) };
}

export async function writeConfig(kv: SyncKV, cfg: SharedConfig): Promise<void> {
  await kv.set({ cfg });
}

/** JSON with non-ASCII escaped, so string length equals byte length. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/** FNV-1a; only used to spot partially synced snapshots. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
