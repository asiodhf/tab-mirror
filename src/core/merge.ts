import {
  cloneSnapshot,
  GROUP_FIELDS,
  KINDS,
  normalize,
  TAB_FIELDS,
  type Kind,
  type Snapshot,
  type Uid,
} from './model';

export interface ShareSettings {
  syncPinned: boolean;
  /** window uids this device keeps to itself */
  excluded: Set<Uid>;
  /** tab uids this device keeps to itself */
  localOnly: Set<Uid>;
}

/** The part of the local browser this device publishes. */
export function toShared(full: Snapshot, s: ShareSettings): Snapshot {
  const out: Snapshot = { w: {}, g: {}, t: {} };
  const x: Uid[] = [];
  for (const w of Object.keys(full.w)) {
    if (s.excluded.has(w)) x.push(w);
    else out.w[w] = {};
  }
  for (const [id, t] of Object.entries(full.t)) {
    if (s.excluded.has(t.w) || s.localOnly.has(id) || (t.p && !s.syncPinned)) x.push(id);
    else out.t[id] = { ...t };
  }
  for (const [id, g] of Object.entries(full.g)) if (!s.excluded.has(g.w)) out.g[id] = { ...g };
  const shared = normalize(out);
  if (x.length) shared.x = x.sort();
  return shared;
}

export interface PeerResult {
  next: Snapshot;
  /** uids the peer stopped sharing; keep them open here but stop sharing too */
  detach: { w: Uid[]; t: Uid[] };
  /** uids the peer shares again; start sharing them here too */
  reattach: { w: Uid[]; t: Uid[] };
}

/**
 * Three-way merge of one peer's changes into the local state. `base` is the
 * peer's snapshot as of the last time this device merged it, so anything
 * that differs between `base` and `remote` is something the peer changed.
 * Applying the same peer state twice is a no-op.
 */
export function applyPeer(local: Snapshot, base: Snapshot, remote: Snapshot): PeerResult {
  const next = cloneSnapshot(local);
  const detach = { w: [] as Uid[], t: [] as Uid[] };
  const reattach = { w: [] as Uid[], t: [] as Uid[] };
  const remoteX = new Set(remote.x ?? []);

  for (const kind of KINDS) {
    const b = base[kind] as Record<Uid, object>;
    const r = remote[kind] as Record<Uid, object>;
    const n = next[kind] as Record<Uid, object>;
    for (const id of new Set([...Object.keys(b), ...Object.keys(r)])) {
      const before = b[id];
      const after = r[id];
      if (!before && after) {
        // Added on the peer. If it's already here (our own change echoing
        // back, or adopted on first sync) keep the local copy.
        if (n[id]) continue;
        n[id] = structuredClone(after);
        if (kind !== 'g') reattach[kind].push(id);
      } else if (before && !after) {
        if (remoteX.has(id) && kind !== 'g') {
          if (n[id]) detach[kind].push(id);
        }
        delete n[id];
      } else if (before && after && n[id]) {
        // Changed on the peer: take each field the peer changed. Fields the
        // peer left alone keep any local edits.
        for (const f of fieldsOf(kind)) {
          const bv = (before as Record<string, unknown>)[f];
          const rv = (after as Record<string, unknown>)[f];
          if (bv === rv) continue;
          if (rv === undefined) delete (n[id] as Record<string, unknown>)[f];
          else (n[id] as Record<string, unknown>)[f] = rv;
        }
      }
      // Changed on the peer but closed here: the local close wins and will
      // reach the peer on the next publish.
    }
  }
  return { next, detach, reattach };
}

function fieldsOf(kind: Kind): readonly string[] {
  return kind === 't' ? TAB_FIELDS : kind === 'g' ? GROUP_FIELDS : [];
}

/**
 * After a browser restart, anything this device last published but which is
 * not open now (Chrome started with a fresh window, or didn't restore
 * everything) is treated as still open, so it gets reopened rather than
 * closed everywhere else.
 */
export function withMissingRestored(current: Snapshot, published: Snapshot, presentAnywhere: Set<Uid>): Snapshot {
  const out = cloneSnapshot(current);
  for (const [id, t] of Object.entries(published.t)) {
    if (out.t[id] || presentAnywhere.has(id)) continue;
    out.t[id] = { ...t };
    out.w[t.w] ??= {};
    if (t.g && published.g[t.g] && !out.g[t.g]) out.g[t.g] = { ...published.g[t.g] };
  }
  return normalize(out);
}
