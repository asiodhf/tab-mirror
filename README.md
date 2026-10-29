# Tab Mirror

Keep the same Chrome windows, tabs and tab groups open on all your computers.

Open a tab on your Windows laptop and it shows up on your MacBook. Close it on the MacBook and it closes on Windows too. Windows, tab groups (names, colors, collapsed state), pinned tabs and tab order all stay in step.

Chrome's built-in sync only lists your other device's tabs under *History → Tabs from other devices*, where you reopen them one at a time. Tab Mirror keeps the actual windows the same.

- **No server, no account.** Data syncs through the Google account you're already signed into in Chrome (`chrome.storage.sync`). Nothing is sent anywhere else.
- **Undo-friendly.** Tabs closed by a sync go to Chrome's normal *Recently closed* list, so **Ctrl/Cmd+Shift+T** brings them back. The popup also keeps a list of them.
- **Safe by default.** If a sync wants to close more than 10 tabs at once, it waits for you to confirm.
- **Light.** A few new tabs from another computer load right away, so they're ready when you click them. A big sync (more than 5 tabs) opens them *unloaded*, a few at a time, so Chrome doesn't slow down; those load when you click them.

## Install

You need Chrome signed into the same Google account on each computer, with sync turned on.

1. Download `tab-mirror-x.y.z-chrome.zip` from the [latest release](../../releases/latest) and unzip it somewhere permanent, such as `Documents/tab-mirror`. Chrome loads the extension from this folder, so don't delete it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder.
4. Do the same on your other computer(s).

Then check that **Extensions** is on in Chrome's sync settings: `chrome://settings/syncSetup` → *Manage what you sync*. That's how the extension's data travels between computers.

The first computer starts sharing right away. On each computer you add after that, the toolbar icon shows **!**. Open the popup to see what will be merged, then click **Update**. Tabs already open on both computers aren't duplicated.

### Updating

Download the new zip, replace the contents of the same folder, and click the ↻ reload button on the Tab Mirror card in `chrome://extensions`. Don't remove and re-add the extension: removing it erases this computer's sync history.

## Using it

Click the toolbar icon to open the popup.

| Control | What it does |
|---|---|
| **Sync this computer** | Turn off to pause. Nothing is sent or applied while paused. |
| **Update** (shown after a pause) | Previews what changed on both sides while you were paused, e.g. *"close 1 tab · send 2 new tabs"*, and applies it when you click. |
| **Update automatically after a pause** | Skip the preview and catch up as soon as you unpause. |
| **Sync pinned tabs** | Applies to all computers. When off, pinned tabs stay on the computer they're on. |
| **Windows** | Turn a window off to keep it on this computer only. The other computer keeps its copy but stops syncing it. |
| **Closed by sync** | Reopen tabs a sync closed, one at a time or a whole batch. |
| **Other computers** | Computers sharing your tabs. *Forget* removes one you no longer use. |

The toolbar badge shows the current state: **off** = paused, **!** = an update is waiting for you, **err** = something went wrong (the popup shows the error).

## How it works

```
 Chrome (Windows)                                      Chrome (Mac)
┌──────────────────────────┐                         ┌──────────────────────────┐
│ tab/group/window events  │                         │ storage.onChanged        │
│      │ (debounce ~1.5s)  │   chrome.storage.sync   │      │                   │
│      ▼                   │  (your Google account)  │      ▼                   │
│ capture → publish        ├────────────────────────►│ merge → apply to Chrome  │
│ apply to Chrome ◄ merge  │◄────────────────────────┤ publish ◄ capture        │
└──────────────────────────┘                         └──────────────────────────┘
```

- Every window, group and tab gets an id that is the same on all computers. Chrome's own ids differ per computer and change on every restart.
- Each computer publishes a snapshot of its windows under its own keys. Two computers never write the same key, so simultaneous changes can't overwrite each other.
- Each computer keeps the last snapshot it saw from every other computer. Comparing that with the new snapshot shows exactly what the other computer changed, which is then applied here.
- Quitting Chrome is not treated as closing every tab. When Chrome starts with a blank window, the tabs from before are reopened.

[CONTRIBUTING.md](CONTRIBUTING.md) has the details.

## Limits

- **Speed:** changes usually arrive within seconds. Google's sync can occasionally take up to a minute.
- **Size:** storage is 100 KB per Google account, shared by all your computers. That's a few hundred tabs per computer. The popup shows how much is used.
- **What syncs:** only web pages (`http`/`https`) and built-in `chrome://` pages. The new tab page, `file://` pages and incognito windows are never synced.
- **What doesn't:** logins, form contents and scroll positions stay on each computer. Only the address of each tab is shared.
- **Browsers:** Chrome only, though other Chromium browsers with `tabGroups` and sync, such as Edge or Brave, may work. All computers must use the same browser account.

## Privacy

Tab addresses and titles are stored in `chrome.storage.sync`, which Google syncs between browsers signed into your account. The extension makes no network requests and has no analytics.

## Development

Requires Node 22+.

```sh
npm install
npm test          # unit and two-computer simulation tests
npm run dev       # opens Chrome with the extension and live reload
npm run build     # production build in .output/chrome-mv3
npm run zip       # release zip in .output/
```

To try your build, load `.output/chrome-mv3` with **Load unpacked**.

### About the extension key

`wxt.config.ts` contains a public `key`. It gives every install the same extension ID (`cilnhnifjagnmkjknmndglicddlcfaih`), which is what lets two computers read each other's `chrome.storage.sync` data. Each person's data still stays in their own Google account. Don't change the key, or existing installs will stop seeing each other.

If you fork this and want your own ID, generate a key:

```sh
openssl genrsa 2048 | openssl pkcs8 -topk8 -nocrypt -out key.pem
openssl rsa -in key.pem -pubout -outform DER | base64 -w0   # paste as `key`
```

Keep `key.pem` private and out of git (it's already in `.gitignore`).

## License

[MIT](LICENSE)
