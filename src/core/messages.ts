import type { Uid } from './model';

/** Messages the popup sends to the background worker. */
export type Message =
  | { t: 'view' }
  | { t: 'pause'; v: boolean }
  | { t: 'autoUpdate'; v: boolean }
  | { t: 'syncPinned'; v: boolean }
  | { t: 'window'; uid: Uid; v: boolean }
  | { t: 'update' }
  | { t: 'syncNow' }
  | { t: 'restore'; index: number; all: boolean }
  | { t: 'forget'; id: string };
