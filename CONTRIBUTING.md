# Contributing

Thanks for helping! Bug reports with steps to reproduce are as welcome as code.

## Setup

```sh
npm install
npm test
npm run dev
```

`npm run dev` opens a separate Chrome profile with the extension loaded and reloads it when you save. To test real syncing between two computers you need two Chrome installs signed into the same Google account, each with the unpacked build loaded.

## Code map

Almost all of the logic is in `src/core/` and doesn't touch `chrome.*` directly, so it runs in tests.

| File | Job |
|---|---|
| `src/core/model.ts` | Snapshot types (windows, groups, tabs keyed by shared uid) and `normalize()` |
| `src/core/capture.ts` | Turns Chrome's windows and tabs into a snapshot; rebuilds the Chrome id ↔ uid map after a restart (`associate`) |
| `src/core/merge.ts` | `toShared` (applies the pinned and per-window settings) and `applyPeer`, the three-way merge of one computer's changes |
| `src/core/apply.ts` | Makes Chrome match a desired snapshot: opens, closes, moves, pins, groups |
| `src/core/summary.ts` | Counts changes for the *Update* preview and the mass-close check |
| `src/core/store.ts` | Chunked per-device storage in `chrome.storage.sync` |
| `src/core/engine.ts` | The sync cycle, pause/resume, safety checks, popup actions |
| `src/platform/chrome.ts` | The real `chrome.*` implementation of `BrowserApi` and storage |
| `src/entrypoints/background.ts` | Wires Chrome events to the engine |
| `src/entrypoints/popup/` | The popup UI |

### The sync cycle (`Engine.run`)

1. Capture the local browser and keep uids stable through the id map. If the map was lost to a restart, rebuild it from the last capture.
2. For each other computer, compare its snapshot with the last one we merged (`bases`) and apply what it changed (`applyPeer`).
3. If that would close a lot of tabs, or we're resuming from a pause, or this is a first install, stop and wait for the user to click **Update**.
4. Otherwise apply the result to Chrome, then publish our own snapshot if it changed.

A few rules keep this safe:

- **Each device writes only `d.<its id>.*` keys**, so concurrent writes never collide.
- **Applying the same peer state twice changes nothing.** Our own changes echo back from peers that adopted them, and that has to be harmless.
- **Chrome quitting isn't "close everything".** A state with zero windows is never published, and on startup anything that was published but isn't open gets reopened.
- **A peer's redirects don't bounce back.** URLs set by a peer are reported as requested until the user navigates that tab (`AppliedUrls` in `capture.ts`).

## Tests

- `test/sync.test.ts` runs two or more engines against `FakeBrowser` and a fake `chrome.storage.sync` (`SyncHub`) to check end-to-end behavior: mirroring, closes, groups, pinned tabs, pause and catch-up, restarts, and conflicts.
- `test/store.test.ts` covers chunked storage.

If you fix a bug, please add a test that reproduces it. Run `npm run typecheck` before sending a PR.

## Releases

Bump `version` in `package.json`, commit, and push a tag such as `v0.2.0`. The release workflow runs the tests, builds the zip and attaches it to a GitHub release.
