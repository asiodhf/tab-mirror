import './style.css';
import type { Pending, View } from '@/core/engine';
import type { Message } from '@/core/messages';

const app = document.getElementById('app')!;

function send<T = unknown>(msg: Message): Promise<T> {
  return chrome.runtime.sendMessage(msg);
}

/** Tiny DOM builder. Page titles go in as text, never as HTML. */
function h(tag: string, props: Record<string, unknown> = {}, ...children: (Node | string | null | false)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = v as string;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

function toggle(label: string, sub: string | null, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', {
    type: 'checkbox',
    role: 'switch',
    'aria-label': label,
    onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked),
  }) as HTMLInputElement;
  input.checked = checked;
  return h(
    'div',
    { class: 'row' },
    h('div', { class: 'label' }, h('span', {}, label), sub && h('span', { class: 'sub' }, sub)),
    h('label', { class: 'toggle' }, input, h('span', { class: 'switch' })),
  );
}

function ago(at: number | undefined): string {
  if (!at) return 'never';
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function pendingCard(p: Pending): HTMLElement {
  const title = {
    resume: 'Changes while paused',
    first: 'Merge with your other computers',
    mass: 'A sync wants to close many tabs',
  }[p.reason];
  const i = p.incoming;
  const o = p.outgoing;
  const here = [
    i.openWindows && `open ${plural(i.openWindows, 'window')}`,
    i.openTabs && `open ${plural(i.openTabs, 'tab')}`,
    i.closeWindows && `close ${plural(i.closeWindows, 'window')}`,
    i.closeTabs && `close ${plural(i.closeTabs, 'tab')}`,
    i.navigateTabs && `update ${plural(i.navigateTabs, 'tab')}`,
    i.rearrangeTabs && `rearrange ${plural(i.rearrangeTabs, 'tab')}`,
    i.groupChanges && `change ${plural(i.groupChanges, 'group')}`,
  ].filter(Boolean);
  const there = [
    o.newTabs && plural(o.newTabs, 'new tab'),
    o.closedTabs && `${o.closedTabs} closed`,
    o.changedTabs && `${o.changedTabs} changed`,
    o.groupChanges && plural(o.groupChanges, 'group change'),
  ].filter(Boolean);
  return h(
    'div',
    { class: 'card' },
    h('strong', {}, title),
    h('p', {}, `On this computer: ${here.length ? here.join(', ') : 'nothing'}`),
    h('p', {}, `To other computers: ${there.length ? there.join(', ') : 'nothing'}`),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'primary', onclick: () => act({ t: 'update' }) }, 'Update'),
    ),
  );
}

function render(v: View): void {
  const state = v.prefs.paused
    ? ['paused', 'Paused']
    : v.pending
      ? ['pending', 'Update ready']
      : v.status.lastError
        ? ['error', 'Sync problem']
        : ['', `Synced ${ago(v.status.lastSyncAt)}`];

  const windows = v.windows.length
    ? h(
        'ul',
        {},
        ...v.windows.map((w) =>
          h(
            'li',
            {},
            toggle(w.title, `${plural(w.tabs, 'tab')}${w.focused ? ' · this window' : ''}`, w.synced, (on) =>
              act({ t: 'window', uid: w.uid, v: on }),
            ),
          ),
        ),
      )
    : h('p', { class: 'empty' }, 'No windows with web pages.');

  const trash = v.trash.slice(0, 8);
  const closed = trash.length
    ? h(
        'ul',
        {},
        ...trash.map((t, index) => {
          const batch = v.trash.filter((x) => x.b === t.b).length;
          return h(
            'li',
            { class: 'row' },
            h('div', { class: 'label' }, h('span', {}, t.ti || t.u), h('span', { class: 'sub' }, ago(t.at))),
            h(
              'div',
              {},
              batch > 1 && index === v.trash.findIndex((x) => x.b === t.b)
                ? h('button', { class: 'link', onclick: () => act({ t: 'restore', index, all: true }) }, `All ${batch}`)
                : null,
              h('button', { class: 'link', onclick: () => act({ t: 'restore', index, all: false }) }, 'Reopen'),
            ),
          );
        }),
      )
    : h('p', { class: 'empty' }, 'Tabs closed by a sync show up here.');

  const peers = v.peers.length
    ? h(
        'ul',
        {},
        ...v.peers.map((p) =>
          h(
            'li',
            { class: 'row' },
            h('div', { class: 'label' }, h('span', {}, p.name), h('span', { class: 'sub' }, `last change ${ago(p.at)}`)),
            h(
              'button',
              {
                class: 'link',
                title: 'Remove a computer you no longer use',
                onclick: () => {
                  if (confirm(`Forget "${p.name}"? Its tabs stay open; it just stops syncing until it changes again.`))
                    act({ t: 'forget', id: p.id });
                },
              },
              'Forget',
            ),
          ),
        ),
      )
    : h('p', { class: 'empty' }, 'Install Tab Mirror on your other computer to start mirroring.');

  app.replaceChildren(
    h(
      'header',
      {},
      h('h1', {}, 'Tab Mirror'),
      h('div', { class: 'state' }, h('span', { class: `dot ${state[0]}` }), state[1]),
    ),
    v.status.lastError ? h('p', { class: 'error-text' }, v.status.lastError) : '',
    v.pending && !v.prefs.paused ? pendingCard(v.pending) : '',
    h(
      'section',
      {},
      toggle('Sync this computer', v.device.name, !v.prefs.paused, (on) => act({ t: 'pause', v: !on })),
      toggle('Sync pinned tabs', 'All computers', v.syncPinned, (on) => act({ t: 'syncPinned', v: on })),
      toggle('Update automatically after a pause', 'Otherwise you review first', v.prefs.autoUpdateOnResume, (on) =>
        act({ t: 'autoUpdate', v: on }),
      ),
    ),
    h('section', {}, h('h2', {}, 'Windows'), windows),
    h('section', {}, h('h2', {}, 'Closed by sync'), closed),
    h('section', {}, h('h2', {}, 'Other computers'), peers),
    h(
      'footer',
      {},
      h('span', {}, `Storage ${Math.ceil(v.quota.used / 1024)} of ${Math.round(v.quota.total / 1024)} KB`),
      h('button', { onclick: () => act({ t: 'syncNow' }) }, 'Sync now'),
    ),
  );
}

async function refresh(): Promise<void> {
  render(await send<View>({ t: 'view' }));
}

async function act(msg: Message): Promise<void> {
  await send(msg);
  await refresh();
}

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') void refresh();
});
void refresh();
