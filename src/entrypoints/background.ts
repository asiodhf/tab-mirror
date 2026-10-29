import { Engine } from '@/core/engine';
import type { Message } from '@/core/messages';
import { chromeApi, localArea, platformName, sessionArea, syncArea } from '@/platform/chrome';

export default defineBackground(() => {
  const engine = new Engine({
    api: chromeApi,
    sync: syncArea,
    local: localArea,
    session: sessionArea,
    now: () => Date.now(),
    deviceName: platformName,
    setBadge(text, color) {
      void chrome.action.setBadgeText({ text });
      void chrome.action.setBadgeBackgroundColor({ color });
    },
  });

  // Local changes: wait for a quiet moment, then publish.
  const changed = () => engine.schedule();
  chrome.tabs.onCreated.addListener(changed);
  chrome.tabs.onMoved.addListener(changed);
  chrome.tabs.onAttached.addListener(changed);
  chrome.tabs.onDetached.addListener(changed);
  chrome.tabs.onRemoved.addListener((_id, info) => engine.schedule(info.isWindowClosing ? 3000 : 1500));
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (change.status === 'complete' && tab.url) void engine.onTabLoaded(id, tab.url);
    // Title and favicon changes alone aren't worth a sync.
    if (change.url !== undefined || change.pinned !== undefined || change.groupId !== undefined) changed();
  });
  chrome.tabs.onReplaced.addListener((added, removed) => void engine.onTabReplaced(added, removed));
  chrome.tabGroups.onCreated.addListener(changed);
  chrome.tabGroups.onUpdated.addListener(changed);
  chrome.tabGroups.onRemoved.addListener(changed);
  chrome.tabGroups.onMoved.addListener(changed);
  chrome.windows.onCreated.addListener(changed);
  // A window closing may be Chrome quitting; give it time to finish.
  chrome.windows.onRemoved.addListener(() => engine.schedule(3000));

  // Remote changes and catch-up moments.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync') void engine.onSyncChanged(Object.keys(changes));
  });
  chrome.runtime.onStartup.addListener(() => void engine.onStartup());
  chrome.runtime.onInstalled.addListener(() => engine.schedule(500));
  chrome.idle.onStateChanged.addListener((state) => {
    if (state === 'active') engine.schedule(0);
  });
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id !== chrome.windows.WINDOW_ID_NONE) engine.schedule(1000);
  });
  void chrome.alarms.create('tick', { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener(() => engine.schedule(0));

  chrome.runtime.onMessage.addListener((msg: Message, _sender, reply) => {
    void handle(msg).then(reply, (e: unknown) => reply({ error: String(e) }));
    return true;
  });

  function handle(msg: Message): Promise<unknown> {
    switch (msg.t) {
      case 'view':
        return engine.describe();
      case 'pause':
        return engine.setPaused(msg.v);
      case 'autoUpdate':
        return engine.setAutoUpdate(msg.v);
      case 'syncPinned':
        return engine.setSyncPinned(msg.v);
      case 'window':
        return engine.setWindowSynced(msg.uid, msg.v);
      case 'update':
        return engine.update();
      case 'syncNow':
        return engine.sync('auto');
      case 'restore':
        return engine.restoreFromTrash(msg.index, msg.all);
      case 'forget':
        return engine.forgetDevice(msg.id);
    }
  }
});
