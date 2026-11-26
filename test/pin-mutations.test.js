import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import * as model from '../src/model.js';
import * as sharedOrder from '../src/shared-order.js';

const source = (await readFile(new URL('../background.js', import.meta.url), 'utf8'))
  .replace(/^import .* from ['"]\.\/src\/model\.js['"];?\r?\n/m, '')
  .replace(/^import ['"]\.\/src\/settings\.js['"];?\r?\n/m, '')
  .replace(/^import .* from ['"]\.\/src\/shared-order\.js['"];?\r?\n/m, '');
const settingsSource = await readFile(new URL('../src/settings.js', import.meta.url), 'utf8');
const pin = (id, url) => ({ id, url, title: id, favIconUrl: '' });

function background({ pins = [], save, saveSession, read, readTab, storage, session = {}, tabs = [] } = {}) {
  const listeners = {};
  const local = storage ?? { pins: structuredClone(pins) };
  const writes = [];
  const created = [];
  const activated = [];
  const event = (name) => ({ addListener: (listener) => (listeners[name] ??= []).push(listener) });
  const chrome = {
    i18n: {
      getMessage: (key) => ({
        pinAmbiguous: 'More than one tab or pin may match. Close duplicates and try again.',
        pinChanged: 'The matching tab changed. Try again.',
      })[key] ?? '',
    },
    sidePanel: { setPanelBehavior: async () => {} },
    runtime: {
      id: 'test',
      onInstalled: event('installed'),
      onStartup: event('startup'),
      onMessage: event('message'),
    },
    storage: {
      local: {
        get: async () => {
          await read?.();
          return structuredClone(local);
        },
        set: async (values) => {
          writes.push(structuredClone(values));
          await save?.(structuredClone(values));
          Object.assign(local, structuredClone(values));
        },
      },
      session: {
        get: async () => structuredClone(session),
        set: async (values) => {
          await saveSession?.(structuredClone(values));
          Object.assign(session, structuredClone(values));
        },
      },
    },
    tabs: {
      onActivated: event('activated'), onAttached: event('attached'), onRemoved: event('tabRemoved'), onReplaced: event('replaced'), onUpdated: event('updated'),
      sendMessage: async () => {},
      get: async (id) => {
        await readTab?.(id);
        const tab = tabs.find((tab) => tab.id === id);
        if (!tab) throw new Error('No tab');
        return structuredClone(tab);
      },
      query: async () => structuredClone(tabs),
      create: async (values) => {
        await setImmediate();
        const tab = { id: 100 + created.length, ...structuredClone(values), url: values.url === 'panel.html' ? 'chrome-extension://test/panel.html' : values.url };
        created.push(tab);
        tabs.push(tab);
        return structuredClone(tab);
      },
      update: async (id, values) => {
        activated.push(id);
        const tab = tabs.find((tab) => tab.id === id);
        if (!tab) throw new Error('No tab');
        Object.assign(tab, values);
        return structuredClone(tab);
      },
    },
    windows: { onRemoved: event('removed'), update: async () => {} },
    commands: { onCommand: event('command') },
  };
  runInNewContext(`${settingsSource}\n${source}`, { chrome, console: { error() {} }, URL, crypto: { randomUUID }, ...model, ...sharedOrder });
  return {
    get pins() { return local.pins; },
    get settings() { return local.settings; },
    writes,
    session, created, activated,
    tabEvent: async (name, ...args) => {
      for (const listener of listeners[name] ?? []) await listener(...args);
      await setImmediate();
    },
    request: (pins) => {
      let respond;
      const response = new Promise((resolve) => { respond = resolve; });
      const keepAlive = listeners.message[0]({ pins }, {}, (value) => respond(structuredClone(value)));
      assert.equal(keepAlive, true, 'el handler mantiene abierto el canal de respuesta de pins');
      return response;
    },
  };
}

test('Calendar abre la pestaña viva después de cambiar de día y conserva el pin', async () => {
  const tabs = [{ id: 20, windowId: 1, url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13' }];
  const app = background({ tabs });
  await app.request({ op: 'add', tab: tabs[0] });
  const id = app.pins[0].id;
  tabs[0].url = 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14';
  assert.deepEqual(await app.request({ op: 'open', id, windowId: 1 }), { ok: true, tabId: 20 });
  assert.deepEqual([app.created, app.activated, app.session.pinTabs], [[], [20], { [id]: 20 }]);
  assert.deepEqual(app.pins.map(({ id, ...value }) => value), [{
    url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13',
    title: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13',
    favIconUrl: '',
  }]);
});

test('Calendar recupera al abrir la pestaña restaurada sin storage.session', async () => {
  const storage = { pins: [] };
  const tabs = [{ id: 20, windowId: 1, url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13' }];
  const first = background({ storage, tabs });
  await first.request({ op: 'add', tab: tabs[0] });
  const id = storage.pins[0].id;
  const restarted = background({
    storage,
    session: {},
    tabs: [{ id: 30, windowId: 1, url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14' }],
  });
  const response = await restarted.request({ op: 'open', id, windowId: 1, candidateId: 30 });
  assert.deepEqual({
    response,
    created: restarted.created,
    activated: restarted.activated,
    pinTabs: restarted.session.pinTabs,
    urls: restarted.pins.map((pin) => pin.url),
  }, {
    response: { ok: true, tabId: 30 },
    created: [],
    activated: [30],
    pinTabs: { [id]: 30 },
    urls: ['https://calendar.google.com/calendar/u/0/r/day/2026/11/13'],
  });
});

test('Calendar reconcile recupera el día siguiente y rechaza otra cuenta', async () => {
  const app = background({
    pins: [pin('calendar', 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13')],
    tabs: [
      { id: 21, windowId: 1, url: 'https://calendar.google.com/calendar/u/1/r/day/2026/11/14' },
      { id: 20, windowId: 1, url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14' },
    ],
  });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'calendar', tabId: 21 }] }), { ok: true });
  assert.deepEqual(app.session, {});
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'calendar', tabId: 20 }] }), { ok: true });
  assert.deepEqual(app.session.pinTabs, { calendar: 20 });
});

test('pinUrls guarda la URL al asociar un pin nuevo sin alterar su dirección original', async () => {
  const storage = { pins: [] };
  const app = background({ storage, tabs: [{ id: 20, windowId: 1, url: 'https://example.com/original' }] });
  assert.deepEqual(await app.request({ op: 'add', tab: { id: 20, windowId: 1, url: 'https://example.com/original' } }), { ok: true });
  assert.deepEqual(storage.pinUrls, { [storage.pins[0].id]: 'https://example.com/original' });
  assert.equal(storage.pins[0].url, 'https://example.com/original');
});

test('pinUrls guarda navegación de una pestaña asociada con el panel cerrado', async () => {
  const storage = { pins: [pin('saved', 'https://example.com/original')], pinUrls: { saved: 'https://example.com/original' } };
  const tabs = [{ id: 20, windowId: 1, url: 'https://example.com/original' }];
  const app = background({ storage, tabs, session: { pinTabs: { saved: 20 } } });
  tabs[0].url = 'https://other.test/navigated?account=personal#section';
  await app.tabEvent('updated', 20, { url: tabs[0].url }, tabs[0]);
  assert.deepEqual(storage, {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/navigated?account=personal#section' },
  });
});

test('pinUrls onUpdated retrasado persiste la URL viva en vez de change.url vieja', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://example.com/original' },
  };
  const tabs = [{ id: 20, windowId: 1, url: 'https://other.test/current' }];
  const app = background({ storage, tabs, session: { pinTabs: { saved: 20 } } });
  await app.tabEvent('updated', 20, { url: 'https://other.test/stale' }, {
    id: 20, windowId: 1, url: 'https://other.test/stale',
  });
  assert.deepEqual(storage, {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/current' },
  });
});

test('pinUrls onUpdated retrasado conserva la pista si la pestaña desapareció', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/last-known' },
  };
  const app = background({ storage, tabs: [], session: { pinTabs: { saved: 20 } } });
  await app.tabEvent('updated', 20, { url: 'about:blank' }, {
    id: 20, windowId: 1, url: 'about:blank',
  });
  assert.deepEqual([storage, app.writes], [{
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/last-known' },
  }, []]);
});

test('pinUrls recupera una pestaña de ID nuevo tras recargar sin storage.session', async () => {
  const storage = { pins: [pin('saved', 'https://example.com/original')], pinUrls: { saved: 'https://other.test/navigated' } };
  const first = background({ storage, session: { pinTabs: { saved: 20 } }, tabs: [{ id: 20, windowId: 1, url: 'https://other.test/navigated' }] });
  assert.deepEqual(await first.request({ op: 'open', id: 'saved', windowId: 1 }), { ok: true, tabId: 20 });
  const restarted = background({ storage, session: {}, tabs: [{ id: 30, windowId: 1, url: 'https://other.test/navigated' }] });
  const response = await restarted.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual([response, restarted.created, restarted.activated, restarted.session.pinTabs], [
    { ok: true, tabId: 30 }, [], [30], { saved: 30 },
  ]);
});

test('pinUrls reconcile conserva la pista de una pestaña restaurada con pendingUrl sin url', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/restored' },
  };
  const app = background({
    storage, session: {},
    tabs: [{ id: 30, windowId: 1, pendingUrl: 'https://other.test/restored' }],
  });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'saved', tabId: 30 }] }), { ok: true });
  assert.deepEqual([app.session.pinTabs, storage], [
    { saved: 30 },
    {
      pins: [pin('saved', 'https://example.com/original')],
      pinUrls: { saved: 'https://other.test/restored' },
    },
  ]);
});

test('pinUrls persiste la URL al reconciliar una asociación nueva', async () => {
  const storage = { pins: [pin('saved', 'https://example.com/docs')] };
  const app = background({ storage, tabs: [{ id: 20, windowId: 1, url: 'https://example.com/docs/app' }] });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'saved', tabId: 20 }] }), { ok: true });
  assert.deepEqual(storage.pinUrls, { saved: 'https://example.com/docs/app' });
});

test('pinUrls borra solo la pista del pin eliminado', async () => {
  const storage = {
    pins: [pin('first', 'https://first.test/'), pin('second', 'https://second.test/')],
    pinUrls: { first: 'https://first.test/live', second: 'https://second.test/live' },
  };
  const app = background({ storage });
  assert.deepEqual(await app.request({ op: 'remove', id: 'first' }), { ok: true });
  assert.deepEqual(storage, {
    pins: [pin('second', 'https://second.test/')],
    pinUrls: { second: 'https://second.test/live' },
  });
});

for (const url of ['about:blank', 'chrome://settings/', 'file:///tmp/private.html']) {
  test(`pinUrls elimina la pista al navegar a ${url}`, async () => {
    const storage = { pins: [pin('saved', 'https://example.com/original')], pinUrls: { saved: 'https://example.com/original', other: 'https://other.test/' } };
    const tabs = [{ id: 20, windowId: 1, url }];
    const app = background({ storage, tabs, session: { pinTabs: { saved: 20 } } });
    await app.tabEvent('updated', 20, { url }, tabs[0]);
    assert.deepEqual(storage, {
      pins: [pin('saved', 'https://example.com/original')],
      pinUrls: { other: 'https://other.test/' },
    });
  });
}

test('pinUrls open no confirma éxito si falla persistir la nueva asociación', async () => {
  const storage = { pins: [pin('saved', 'https://example.com/docs')] };
  const app = background({
    storage,
    tabs: [{ id: 20, windowId: 1, url: 'https://example.com/docs/app' }],
    save: async () => { throw new Error('storage unavailable'); },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1, candidateId: 20 }), {
    ok: false, error: 'storage unavailable',
  });
});

test('pinUrls open reutiliza la pestaña creada si falla guardar la pista y se reintenta', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/closed' },
  };
  let writes = 0;
  const app = background({
    storage,
    save: async () => {
      if (++writes === 1) throw new Error('storage unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'storage unavailable',
  });
  assert.deepEqual(app.created.map(({ id, url }) => ({ id, url })), [
    { id: 100, url: 'https://example.com/original' },
  ]);
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual({
    response,
    created: app.created.map(({ id, url }) => ({ id, url })),
    activated: app.activated,
    pinTabs: app.session.pinTabs,
    pinUrls: storage.pinUrls,
  }, {
    response: { ok: true, tabId: 100 },
    created: [{ id: 100, url: 'https://example.com/original' }],
    activated: [100],
    pinTabs: { saved: 100 },
    pinUrls: { saved: 'https://example.com/original' },
  });
});

test('pinUrls open recupera la pestaña creada tras fallar storage.session una vez', async () => {
  const storage = {
    pins: [pin('saved', 'https://original.test/')],
    pinUrls: { saved: 'https://other.test/closed' },
  };
  let writes = 0;
  const app = background({
    storage, session: {},
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'session unavailable',
  });
  assert.deepEqual(app.created.map(({ id, url }) => ({ id, url })), [
    { id: 100, url: 'https://original.test/' },
  ]);
  assert.deepEqual(app.session.pinTabs ?? {}, {});
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual({
    response,
    created: app.created.map(({ id, url }) => ({ id, url })),
    activated: app.activated,
    pinTabs: app.session.pinTabs,
    pinUrls: storage.pinUrls,
  }, {
    response: { ok: true, tabId: 100 },
    created: [{ id: 100, url: 'https://original.test/' }],
    activated: [100],
    pinTabs: { saved: 100 },
    pinUrls: { saved: 'https://original.test/' },
  });
});

test('pinUrls open con asociación null reutiliza la pestaña creada tras fallar storage.session', async () => {
  const storage = {
    pins: [pin('saved', 'https://original.test/')],
    pinUrls: { saved: 'https://other.test/closed' },
  };
  let writes = 0;
  const app = background({
    storage, session: { pinTabs: { saved: null } },
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'session unavailable',
  });
  assert.deepEqual(app.created.map(({ id, url }) => ({ id, url })), [
    { id: 100, url: 'https://original.test/' },
  ]);
  assert.deepEqual(app.session.pinTabs, { saved: null });
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual({
    response,
    created: app.created.map(({ id, url }) => ({ id, url })),
    activated: app.activated,
    pinTabs: app.session.pinTabs,
    pinUrls: storage.pinUrls,
  }, {
    response: { ok: true, tabId: 100 },
    created: [{ id: 100, url: 'https://original.test/' }],
    activated: [100],
    pinTabs: { saved: 100 },
    pinUrls: { saved: 'https://original.test/' },
  });
});

test('pinUrls no asocia la pestaña a dos pins tras fijarla durante un reintento pendiente', async () => {
  const storage = {
    pins: [pin('saved', 'https://original.test/')],
    pinUrls: { saved: 'https://other.test/closed' },
  };
  const tabs = [];
  let writes = 0;
  const app = background({
    storage, tabs, session: { pinTabs: { saved: null } },
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'session unavailable',
  });
  assert.deepEqual(app.created.map((tab) => tab.id), [100]);
  tabs[0].url = 'https://other.test/manual';
  tabs[0].title = 'Manual';
  await app.tabEvent('updated', 100, { url: tabs[0].url }, tabs[0]);
  assert.deepEqual(await app.request({ op: 'add', tab: tabs[0] }), { ok: true });
  await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.equal(Object.values(app.session.pinTabs).filter((tabId) => tabId === 100).length, 1);
  assert.equal(storage.pins.filter((pin) => pin.id === 'saved').length, 1);
});

test('pinUrls open respeta la asociación reconciliada frente a una reserva pendiente anterior', async () => {
  const storage = {
    pins: [pin('saved', 'https://original.test/')],
    pinUrls: { saved: 'https://original.test/' },
  };
  const tabs = [];
  let writes = 0;
  const app = background({
    storage, tabs, session: {},
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'session unavailable',
  });
  assert.deepEqual(app.created.map((tab) => tab.id), [100]);
  tabs[0].url = 'https://other.test/navigated';
  await app.tabEvent('updated', 100, { url: tabs[0].url }, tabs[0]);
  tabs.push({ id: 200, windowId: 1, url: 'https://original.test/' });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'saved', tabId: 200 }] }), { ok: true });
  assert.deepEqual(app.session.pinTabs, { saved: 200 });
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual([response, app.activated, app.session.pinTabs, app.created.map((tab) => tab.id)], [
    { ok: true, tabId: 200 }, [200], { saved: 200 }, [100],
  ]);
});

test('pinUrls open no recupera una reserva obsoleta después de cerrar la pestaña reconciliada', async () => {
  const storage = {
    pins: [pin('saved', 'https://original.test/')],
    pinUrls: { saved: 'https://original.test/' },
  };
  const tabs = [];
  let writes = 0;
  const app = background({
    storage, tabs, session: {},
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'session unavailable',
  });
  tabs[0].url = 'https://other.test/navigated';
  await app.tabEvent('updated', 100, { url: tabs[0].url }, tabs[0]);
  tabs.push({ id: 200, windowId: 1, url: 'https://original.test/' });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'saved', tabId: 200 }] }), { ok: true });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), { ok: true, tabId: 200 });
  tabs.splice(tabs.findIndex((tab) => tab.id === 200), 1);
  await app.tabEvent('tabRemoved', 200, { windowId: 1, isWindowClosing: false });
  assert.deepEqual(app.session.pinTabs, { saved: null });
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual([response, app.activated, app.session.pinTabs, app.created.map((tab) => tab.id)], [
    { ok: true, tabId: 101 }, [200], { saved: 101 }, [100, 101],
  ]);
});

test('pinUrls open reutiliza el reemplazo de una pestaña pendiente tras fallar storage.session', async () => {
  const storage = {
    pins: [pin('saved', 'https://original.test/')],
    pinUrls: { saved: 'https://other.test/closed' },
  };
  const tabs = [];
  let writes = 0;
  const app = background({
    storage, tabs, session: { pinTabs: { saved: null } },
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'session unavailable',
  });
  assert.deepEqual(app.created.map((tab) => tab.id), [100]);
  tabs.splice(0, 1, { id: 200, windowId: 1, url: 'https://other.test/replacement' });
  await app.tabEvent('replaced', 200, 100);
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual({
    response,
    created: app.created.map((tab) => tab.id),
    activated: app.activated,
    pinTabs: app.session.pinTabs,
    pinUrls: storage.pinUrls,
  }, {
    response: { ok: true, tabId: 200 },
    created: [100],
    activated: [200],
    pinTabs: { saved: 200 },
    pinUrls: { saved: 'https://other.test/replacement' },
  });
});

test('pinUrls open rechaza la candidata que cambia de cuenta entre query y get', async () => {
  const storage = {
    pins: [pin('saved', 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13')],
    pinUrls: { saved: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14?authuser=personal@example.com' },
  };
  const tabs = [{
    id: 20, windowId: 1,
    url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14?authuser=personal@example.com',
  }];
  const app = background({
    storage, tabs,
    readTab: async (id) => {
      if (id === 20) tabs[0].url = 'https://calendar.google.com/calendar/u/1/r/day/2026/11/14?authuser=work@example.com';
    },
  });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1 }), {
    ok: false, error: 'The matching tab changed. Try again.',
  });
  assert.deepEqual([app.created, app.activated, app.session.pinTabs ?? {}, app.writes], [[], [], {}, []]);
  assert.deepEqual(storage.pinUrls, {
    saved: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14?authuser=personal@example.com',
  });
});

test('pinUrls reconcile no confirma éxito si falla persistir la nueva asociación', async () => {
  const app = background({
    pins: [pin('saved', 'https://example.com/docs')],
    tabs: [{ id: 20, windowId: 1, url: 'https://example.com/docs/app' }],
    save: async () => { throw new Error('storage unavailable'); },
  });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'saved', tabId: 20 }] }), {
    ok: false, error: 'storage unavailable',
  });
});

test('pinUrls open no adjudica una URL persistida con dos pestañas idénticas', async () => {
  const storage = { pins: [pin('saved', 'https://example.com/original')], pinUrls: { saved: 'https://other.test/live' } };
  const app = background({ storage, tabs: [
    { id: 20, windowId: 1, url: 'https://other.test/live' },
    { id: 21, windowId: 1, url: 'https://other.test/live', active: true },
  ] });
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1, candidateId: 20 });
  assert.equal(response.ok, false);
  assert.equal(typeof response.error, 'string');
  assert.notEqual(response.error, '');
  assert.deepEqual([app.created, app.activated, app.session.pinTabs ?? {}], [[], [], {}]);
});

test('pinUrls open rechaza un candidateId de Calendar con authuser distinto', async () => {
  const storage = {
    pins: [pin('saved', 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13?authuser=personal@example.com')],
    pinUrls: { saved: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/14?authuser=personal@example.com' },
  };
  const app = background({ storage, tabs: [{
    id: 20, windowId: 1,
    url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13?authuser=work@example.com',
  }] });
  assert.deepEqual(await app.request({ op: 'open', id: 'saved', windowId: 1, candidateId: 20 }), { ok: true, tabId: 100 });
  assert.deepEqual(app.activated, []);
  assert.equal(app.created[0].url, 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13?authuser=personal@example.com');
});

test('pinUrls Calendar open recupera la última cuenta navegada en vez de la cuenta original', async () => {
  const storage = {
    pins: [pin('saved', 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13')],
    pinUrls: { saved: 'https://calendar.google.com/calendar/u/1/r/day/2026/11/14' },
  };
  const app = background({ storage, session: {}, tabs: [
    { id: 20, windowId: 1, url: 'https://calendar.google.com/calendar/u/1/r/day/2026/11/15' },
    { id: 21, windowId: 1, url: 'https://calendar.google.com/calendar/u/0/r/day/2026/11/15', active: true },
  ] });
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual({
    response, created: app.created, activated: app.activated,
    pinTabs: app.session.pinTabs, pinUrls: storage.pinUrls, pins: storage.pins,
  }, {
    response: { ok: true, tabId: 20 }, created: [], activated: [20],
    pinTabs: { saved: 20 },
    pinUrls: { saved: 'https://calendar.google.com/calendar/u/1/r/day/2026/11/15' },
    pins: [pin('saved', 'https://calendar.google.com/calendar/u/0/r/day/2026/11/13')],
  });
});

test('add con fila desactualizada guarda la URL viva del tab y su pista', async () => {
  const storage = { pins: [] };
  const app = background({ storage, tabs: [{
    id: 20, windowId: 1, url: 'https://example.com/current', title: 'Current', favIconUrl: 'https://example.com/current.ico',
  }] });
  assert.deepEqual(await app.request({ op: 'add', tab: {
    id: 20, windowId: 1, url: 'https://example.com/stale', title: 'Stale', favIconUrl: 'https://example.com/stale.ico',
  } }), { ok: true });
  assert.deepEqual(storage.pins.map(({ id, ...value }) => value), [{
    url: 'https://example.com/current', title: 'Current', favIconUrl: 'https://example.com/current.ico',
  }]);
  assert.deepEqual([storage.pinUrls, app.session.pinTabs], [
    { [storage.pins[0].id]: 'https://example.com/current' },
    { [storage.pins[0].id]: 20 },
  ]);
});

test('add con fila desactualizada rechaza la pestaña cerrada sin guardar un pin', async () => {
  const storage = { pins: [] };
  const app = background({ storage, tabs: [] });
  assert.deepEqual(await app.request({ op: 'add', tab: {
    id: 20, windowId: 1, url: 'https://example.com/stale', title: 'Stale',
  } }), { ok: false, error: 'No tab' });
  assert.deepEqual([storage, app.writes, app.session.pinTabs ?? {}], [{ pins: [] }, [], {}]);
});

test('add dos veces a la misma pestaña después de navegar conserva un solo pin', async () => {
  const storage = { pins: [] };
  const tabs = [{ id: 20, windowId: 1, url: 'https://example.com/original', title: 'Original' }];
  const app = background({ storage, tabs });
  assert.deepEqual(await app.request({ op: 'add', tab: tabs[0] }), { ok: true });
  const id = storage.pins[0].id;
  tabs[0].url = 'https://other.test/navigated';
  tabs[0].title = 'Navigated';
  await app.tabEvent('updated', 20, { url: tabs[0].url }, tabs[0]);
  assert.deepEqual(await app.request({ op: 'add', tab: tabs[0] }), { ok: true });
  assert.deepEqual(storage, {
    pins: [{ id, url: 'https://example.com/original', title: 'Original', favIconUrl: '' }],
    pinUrls: { [id]: 'https://other.test/navigated' },
  });
  assert.deepEqual(app.session.pinTabs, { [id]: 20 });
});

test('add recupera la pestaña después de remove con asociación de sesión huérfana', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://example.com/original' },
  };
  const session = { pinTabs: { saved: 20 } };
  let writes = 0;
  const tabs = [{ id: 20, windowId: 1, url: 'https://example.com/original', title: 'Original' }];
  const app = background({
    storage, session, tabs,
    saveSession: async () => {
      if (++writes === 1) throw new Error('session unavailable');
    },
  });
  assert.deepEqual(await app.request({ op: 'remove', id: 'saved' }), {
    ok: false, error: 'session unavailable',
  });
  assert.deepEqual([storage.pins, session.pinTabs], [[], { saved: 20 }]);
  assert.deepEqual(await app.request({ op: 'add', tab: tabs[0] }), { ok: true });
  assert.deepEqual(storage.pins.map(({ id, ...value }) => value), [{
    url: 'https://example.com/original', title: 'Original', favIconUrl: '',
  }]);
  const id = storage.pins[0].id;
  assert.deepEqual([storage.pinUrls, session.pinTabs], [
    { [id]: 'https://example.com/original' }, { [id]: 20 },
  ]);
});

test('add persiste el pin desde un mensaje sin pestaña emisora', async () => {
  const app = background();
  assert.deepEqual(await app.request({ op: 'add', tab: { url: 'https://example.com/docs#top', title: 'Docs' } }), { ok: true });
  assert.deepEqual(app.pins.map(({ id, ...value }) => value), [
    { url: 'https://example.com/docs', title: 'Docs', favIconUrl: '' },
  ]);
  assert.match(app.pins[0].id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
});

test('remove conserva los demás pins', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/'), pin('b', 'https://b.test/')] });
  assert.deepEqual(await app.request({ op: 'remove', id: 'a' }), { ok: true });
  assert.deepEqual(app.pins, [{ id: 'b', url: 'https://b.test/', title: 'b', favIconUrl: '' }]);
});

test('move inserta delante del destino y permite mover al final', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/'), pin('b', 'https://b.test/'), pin('c', 'https://c.test/')] });
  await app.request({ op: 'move', id: 'c', beforeId: 'a' });
  assert.deepEqual(app.pins.map((value) => value.id), ['c', 'a', 'b']);
  await app.request({ op: 'move', id: 'c', beforeId: null });
  assert.deepEqual(app.pins.map((value) => value.id), ['a', 'b', 'c']);
});

test('import agrega solo direcciones nuevas y devuelve la cantidad persistida', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/')] });
  const response = await app.request({ op: 'import', text: JSON.stringify({
    app: 'tab-shelf',
    pins: [
      { url: 'http://a.test/#duplicate' },
      { url: 'https://b.test/#first', title: 'B' },
      { url: 'https://b.test/#duplicate' },
      { url: 'chrome://settings' },
    ],
    settings: { side: 'right', width: 999, disabledHosts: [' Example.COM ', 'example.com'] },
  }) });
  assert.deepEqual(response, { ok: true, added: 1 });
  assert.deepEqual(app.pins.map(({ id, ...value }) => value), [
    { url: 'https://a.test/', title: 'a', favIconUrl: '' },
    { url: 'https://b.test/', title: 'B', favIconUrl: '' },
  ]);
  assert.deepEqual(app.settings, {
    side: 'right', mode: 'hover', width: 340, opacity: 100, accent: '', zone: 32,
    speed: 'normal', density: 'comfortable', disabledHosts: ['example.com'],
  });
  assert.equal(app.writes.length, 1);
  assert.deepEqual(Object.keys(app.writes[0]).sort(), ['pins', 'settings']);
});

test('import vacío conserva los pins y confirma cero agregados', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/')] });
  assert.deepEqual(await app.request({ op: 'import', text: '{"app":"tab-shelf","pins":[]}' }), { ok: true, added: 0 });
  assert.deepEqual(app.pins, [{ id: 'a', url: 'https://a.test/', title: 'a', favIconUrl: '' }]);
});

test('import inválido informa el error sin escribir pins ni ajustes', async () => {
  for (const text of ['{', '{"app":"other","pins":[]}', '{"app":"tab-shelf","pins":null}']) {
    const app = background({ pins: [pin('a', 'https://a.test/')] });
    const response = await app.request({ op: 'import', text });
    assert.equal(response.ok, false);
    assert.equal(typeof response.error, 'string');
    assert.notEqual(response.error, '');
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.pins, [{ id: 'a', url: 'https://a.test/', title: 'a', favIconUrl: '' }]);
  }
});

test('step calcula cada movimiento concurrente sobre el orden ya persistido', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/'), pin('b', 'https://b.test/'), pin('c', 'https://c.test/')] });
  assert.deepEqual(await Promise.all([
    app.request({ op: 'step', id: 'c', step: -1 }),
    app.request({ op: 'step', id: 'c', step: -1 }),
  ]), [{ ok: true, position: 2 }, { ok: true, position: 1 }]);
  assert.deepEqual(app.pins.map((value) => value.id), ['c', 'a', 'b']);
});

test('step en los extremos conserva el orden y devuelve cero', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/'), pin('b', 'https://b.test/')] });
  assert.deepEqual(await app.request({ op: 'step', id: 'a', step: -1 }), { ok: true, position: 0 });
  assert.deepEqual(await app.request({ op: 'step', id: 'b', step: 1 }), { ok: true, position: 0 });
  assert.deepEqual(app.pins.map((value) => value.id), ['a', 'b']);
});

test('dos add concurrentes conservan ambas escrituras', async () => {
  let release;
  let started;
  const saving = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  let writes = 0;
  const app = background({ save: async () => {
    if (++writes === 1) { started(); await gate; }
  } });
  const first = app.request({ op: 'add', tab: { url: 'https://a.test/' } });
  await saving;
  const second = app.request({ op: 'add', tab: { url: 'https://b.test/' } });
  await setImmediate();
  release();
  assert.deepEqual(await Promise.all([first, second]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(app.pins.map((value) => value.url), ['https://a.test/', 'https://b.test/']);
});

test('el ack de pins espera a que termine storage.set', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const app = background({ save: () => gate });
  const responses = [];
  const request = app.request({ op: 'add', tab: { url: 'https://a.test/' } }).then((response) => responses.push(response));
  await setImmediate();
  assert.deepEqual(responses, []);
  release();
  await request;
  assert.deepEqual(responses, [{ ok: true }]);
  assert.deepEqual(app.pins.map((value) => value.url), ['https://a.test/']);
});

test('un error de lectura se informa y no bloquea el siguiente comando', async () => {
  let reads = 0;
  const app = background({ read: async () => {
    if (++reads === 1) throw new Error('storage read unavailable');
  } });
  assert.deepEqual(await app.request({ op: 'add', tab: { url: 'https://a.test/' } }), { ok: false, error: 'storage read unavailable' });
  assert.deepEqual(app.writes, []);
  assert.deepEqual(await app.request({ op: 'add', tab: { url: 'https://b.test/' } }), { ok: true });
  assert.deepEqual(app.pins.map((value) => value.url), ['https://b.test/']);
});

test('los comandos inválidos devuelven error sin escribir', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/')] });
  for (const [command, error] of [
    [{ op: 'unknown' }, 'Invalid pin operation'],
    [{ op: 'add', tab: { url: 42 } }, 'Invalid pin'],
    [{ op: 'remove', id: 42 }, 'Invalid pin ID'],
    [{ op: 'move', id: 'a', beforeId: 42 }, 'Invalid destination'],
    [{ op: 'step', id: 'a', step: 0 }, 'Invalid pin step'],
  ]) {
    assert.deepEqual(await app.request(command), { ok: false, error });
  }
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.pins, [{ id: 'a', url: 'https://a.test/', title: 'a', favIconUrl: '' }]);
});

test('un worker recreado conserva los pins persistidos por el anterior', async () => {
  const storage = { pins: [pin('a', 'https://a.test/')], settings: { side: 'right' } };
  const first = background({ storage });
  assert.deepEqual(await first.request({ op: 'add', tab: { url: 'https://b.test/' } }), { ok: true });
  const restarted = background({ storage });
  assert.deepEqual(await restarted.request({ op: 'add', tab: { url: 'https://c.test/' } }), { ok: true });
  assert.deepEqual(restarted.pins.map((value) => value.url), ['https://a.test/', 'https://b.test/', 'https://c.test/']);
  assert.deepEqual(restarted.settings, { side: 'right' });
});

test('un error de storage se informa y no bloquea la siguiente mutación', async () => {
  let writes = 0;
  const app = background({ save: async () => {
    if (++writes === 1) throw new Error('storage unavailable');
  } });
  assert.deepEqual(await app.request({ op: 'add', tab: { url: 'https://a.test/' } }), { ok: false, error: 'storage unavailable' });
  assert.deepEqual(app.pins, []);
  assert.deepEqual(await app.request({ op: 'add', tab: { url: 'https://b.test/' } }), { ok: true });
  assert.deepEqual(app.pins.map((value) => value.url), ['https://b.test/']);
});

test('add asocia la pestaña al id persistido del pin', async () => {
  const app = background({ tabs: [{ id: 20, windowId: 1, url: 'https://a.test/' }] });
  await app.request({ op: 'add', tab: { id: 20, windowId: 1, url: 'https://a.test/' } });
  assert.deepEqual([Object.keys(app.session.pinTabs ?? {}).length, app.session.pinTabs?.[app.pins[0].id]], [1, 20]);
});

test('dos open concurrentes del mismo pin crean una sola pestaña', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/')], session: { pinTabs: { a: null } } });
  const responses = await Promise.all([
    app.request({ op: 'open', id: 'a', windowId: 1 }),
    app.request({ op: 'open', id: 'a', windowId: 1 }),
  ]);
  assert.deepEqual(responses, [{ ok: true, tabId: 100 }, { ok: true, tabId: 100 }]);
  assert.deepEqual(app.created.map(({ id, url, windowId }) => ({ id, url, windowId })), [{ id: 100, url: 'https://a.test/', windowId: 1 }]);
  assert.deepEqual(app.session.pinTabs, { a: 100 });
});

test('open conserva la identidad del pin después de navegar a otra dirección', async () => {
  const tabs = [{ id: 20, windowId: 1, url: 'https://elsewhere.test/page' }];
  const app = background({ pins: [pin('a', 'https://a.test/')], tabs, session: { pinTabs: { a: 20 } } });
  assert.deepEqual(await app.request({ op: 'open', id: 'a', windowId: 1 }), { ok: true, tabId: 20 });
  assert.deepEqual([app.created, app.activated, app.session.pinTabs], [[], [20], { a: 20 }]);
});

test('cerrar una pestaña conserva el pin y marca su asociación como null', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/')], session: { pinTabs: { a: 20, b: 30 } } });
  await app.tabEvent('tabRemoved', 20, { windowId: 1, isWindowClosing: false });
  assert.deepEqual([app.pins, app.session.pinTabs], [[pin('a', 'https://a.test/')], { a: null, b: 30 }]);
});

test('onReplaced recupera la URL del reemplazo cuyo onUpdated llegó primero', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://example.com/original' },
  };
  const tabs = [{ id: 21, windowId: 1, url: 'https://other.test/replacement' }];
  const app = background({ storage, tabs, session: { pinTabs: { saved: 20 } } });
  await app.tabEvent('updated', 21, { url: tabs[0].url }, tabs[0]);
  await app.tabEvent('replaced', 21, 20);
  assert.deepEqual([app.session.pinTabs, storage.pinUrls], [
    { saved: 21 }, { saved: 'https://other.test/replacement' },
  ]);
  const restarted = background({
    storage, session: {},
    tabs: [{ id: 30, windowId: 1, url: 'https://other.test/replacement' }],
  });
  const response = await restarted.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual([response, restarted.created, restarted.activated, restarted.session.pinTabs], [
    { ok: true, tabId: 30 }, [], [30], { saved: 30 },
  ]);
});

test('onReplaced conserva la pista si falla transitoriamente leer el reemplazo', async () => {
  const storage = {
    pins: [pin('saved', 'https://example.com/original')],
    pinUrls: { saved: 'https://other.test/last-known' },
  };
  const app = background({
    storage,
    session: { pinTabs: { saved: 20 } },
    tabs: [{ id: 21, windowId: 1, url: 'https://other.test/replacement' }],
    readTab: async (id) => {
      if (id === 21) throw new Error('Tab temporarily unavailable');
    },
  });
  await app.tabEvent('replaced', 21, 20);
  assert.deepEqual([app.session.pinTabs, storage], [
    { saved: 21 },
    {
      pins: [pin('saved', 'https://example.com/original')],
      pinUrls: { saved: 'https://other.test/last-known' },
    },
  ]);
});

test('pins.open ignora una pestaña ajena sin url ni pendingUrl', async () => {
  const app = background({
    pins: [pin('saved', 'https://example.com/original')],
    tabs: [{ id: 20, windowId: 1 }],
  });
  const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
  assert.deepEqual({
    response,
    created: app.created.map(({ id, url, windowId }) => ({ id, url, windowId })),
    activated: app.activated,
    pinTabs: app.session.pinTabs,
  }, {
    response: { ok: true, tabId: 100 },
    created: [{ id: 100, url: 'https://example.com/original', windowId: 1 }],
    activated: [],
    pinTabs: { saved: 100 },
  });
});

test('onReplaced transfiere la identidad al nuevo tabId', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/')], session: { pinTabs: { a: 20, b: 30 } } });
  await app.tabEvent('replaced', 21, 20);
  assert.deepEqual(app.session.pinTabs, { a: 21, b: 30 });
});

test('remove elimina la asociación del pin sin borrar las demás', async () => {
  const app = background({ pins: [pin('a', 'https://a.test/'), pin('b', 'https://b.test/')], session: { pinTabs: { a: 20, b: 30 } } });
  await app.request({ op: 'remove', id: 'a' });
  assert.deepEqual(app.session.pinTabs, { b: 30 });
});

test('un worker reiniciado recupera la identidad desde la sesión compartida', async () => {
  const storage = { pins: [] };
  const session = {};
  const tabs = [{ id: 20, windowId: 1, url: 'https://a.test/' }];
  const first = background({ storage, session, tabs });
  await first.request({ op: 'add', tab: tabs[0] });
  tabs[0].url = 'https://elsewhere.test/';
  const restarted = background({ storage, session, tabs });
  assert.deepEqual(await restarted.request({ op: 'open', id: storage.pins[0].id, windowId: 1 }), { ok: true, tabId: 20 });
  assert.deepEqual([restarted.created, restarted.activated], [[], [20]]);
});

test('reconcile adopta un candidato preexistente y conserva su identidad al navegar', async () => {
  const pins = [pin('a', 'https://a.test/docs')];
  const tabs = [{ id: 20, windowId: 1, url: 'https://a.test/docs/app' }];
  const app = background({ pins, tabs, session: {} });
  assert.deepEqual(await app.request({ op: 'reconcile', matches: [{ id: 'a', tabId: 20 }] }), { ok: true });
  assert.deepEqual(app.session.pinTabs, { a: 20 });
  tabs[0].url = 'https://elsewhere.test/navigated';
  const view = model.buildView([{ id: 1, type: 'normal', left: 0, tabs }], pins, {
    currentWindowId: 1, emptyTitle: 'New tab', pinTabs: app.session.pinTabs,
  });
  assert.deepEqual([view.pins[0].openTabId, view.windows[0].tabs[0].pinId], [20, 'a']);
  assert.deepEqual(await app.request({ op: 'open', id: 'a', windowId: 1 }), { ok: true, tabId: 20 });
  assert.deepEqual(app.created, []);
});

test('dos reconciliaciones concurrentes no adjudican una pestaña ambigua a ningún pin', async () => {
  const app = background({
    pins: [pin('a', 'https://a.test/docs?account=first'), pin('b', 'https://a.test/docs?account=second')],
    tabs: [{ id: 20, windowId: 1, url: 'https://a.test/docs/app' }],
    session: {},
  });
  assert.deepEqual(await Promise.all([
    app.request({ op: 'reconcile', matches: [{ id: 'a', tabId: 20 }] }),
    app.request({ op: 'reconcile', matches: [{ id: 'b', tabId: 20 }] }),
  ]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(app.session.pinTabs ?? {}, {});
});

test('dos reconciliaciones concurrentes conservan ambas asociaciones no ambiguas', async () => {
  const app = background({
    pins: [pin('a', 'https://a.test/docs'), pin('b', 'https://b.test/docs')],
    tabs: [
      { id: 20, windowId: 1, url: 'https://a.test/docs/app' },
      { id: 30, windowId: 1, url: 'https://b.test/docs/app' },
    ],
    session: {},
  });
  assert.deepEqual(await Promise.all([
    app.request({ op: 'reconcile', matches: [{ id: 'a', tabId: 20 }] }),
    app.request({ op: 'reconcile', matches: [{ id: 'b', tabId: 30 }] }),
  ]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(app.session.pinTabs, { a: 20, b: 30 });
});

test('open fallido durante onReplaced no crea otra pestaña y permite reutilizar el reemplazo', async () => {
  let started;
  let rejectRead;
  const reading = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((_resolve, reject) => { rejectRead = reject; });
  const app = background({
    pins: [pin('a', 'https://a.test/')],
    session: { pinTabs: { a: 20 } },
    tabs: [{ id: 21, windowId: 1, url: 'https://a.test/replaced' }],
    readTab: async (id) => {
      if (id === 20) { started(); await gate; }
    },
  });
  const opening = app.request({ op: 'open', id: 'a', windowId: 1 });
  await reading;
  const replacing = app.tabEvent('replaced', 21, 20);
  rejectRead(new Error('Tab replaced'));
  assert.deepEqual(await opening, { ok: false, error: 'Tab replaced' });
  await replacing;
  assert.deepEqual([app.created, app.session.pinTabs], [[], { a: 21 }]);
  assert.deepEqual(await app.request({ op: 'open', id: 'a', windowId: 1 }), { ok: true, tabId: 21 });
  assert.deepEqual([app.created, app.activated], [[], [21]]);
});

for (const { name, url, last, open } of [
  { name: 'una única subruta de la última URL', url: 'https://github.com/o/r', last: 'https://github.com/o/r', open: 'https://github.com/o/r/issues' },
  { name: 'la única pestaña con la URL guardada', url: 'https://a.com/inbox', last: 'https://a.com/msg/1', open: 'https://a.com/inbox' },
]) {
  test(`pinUrls open con asociación perdida activa ${name}`, async () => {
    const storage = { pins: [pin('saved', url)], pinUrls: { saved: last } };
    const app = background({ storage, session: {}, tabs: [{ id: 20, windowId: 1, url: open }] });
    const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
    assert.deepEqual(
      [response, app.created, app.activated, app.session.pinTabs],
      [{ ok: true, tabId: 20 }, [], [20], { saved: 20 }],
    );
  });
}

for (const { name, url, last, open } of [
  { name: 'dos subrutas posibles', url: 'https://github.com/o/r', last: 'https://github.com/o/r', open: ['https://github.com/o/r/issues', 'https://github.com/o/r/pulls'] },
  { name: 'dos pestañas con la URL guardada', url: 'https://a.com/inbox', last: 'https://a.com/msg/1', open: ['https://a.com/inbox', 'https://a.com/inbox'] },
]) {
  test(`pinUrls open con asociación perdida rechaza por ambigüedad ${name}`, async () => {
    const storage = { pins: [pin('saved', url)], pinUrls: { saved: last } };
    const app = background({ storage, session: {}, tabs: open.map((item, i) => ({ id: 20 + i, windowId: 1, url: item })) });
    const response = await app.request({ op: 'open', id: 'saved', windowId: 1 });
    assert.deepEqual(
      [response, app.created, app.activated, app.session.pinTabs ?? {}],
      [{ ok: false, error: 'More than one tab or pin may match. Close duplicates and try again.' }, [], [], {}],
    );
  });
}
