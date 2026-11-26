import { addPin, removePin, movePin, parseBackup, normalizeUrl, matchPin, pinMatches, buildView, PLACEHOLDER_URL } from './src/model.js';
import './src/settings.js';
import { reconcileOrder, moveInOrder } from './src/shared-order.js';

const OVERLAY_FILES = ['src/settings.js', 'overlay.js'];

// sin side panel el mismo panel.html abre como popup de la acción
function configure() {
  if (chrome.sidePanel) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
  } else {
    chrome.action.setPopup({ popup: 'panel.html' }).catch(console.error);
  }
}

configure();
chrome.runtime.onInstalled.addListener(configure);
chrome.runtime.onStartup.addListener(configure);

let pinQueue = Promise.resolve();
const pendingPinTabs = new Map();
function queuePinWork(action) {
  const next = pinQueue.then(action);
  pinQueue = next.catch(() => {});
  return next;
}

async function moveSafely(tab, windowId) {
  if (tab.windowId === windowId) return;
  const sourceTabs = await chrome.tabs.query({ windowId: tab.windowId });
  const { placeholders = [] } = await chrome.storage.session.get('placeholders');
  const panelUrl = `chrome-extension://${chrome.runtime.id}/panel.html`;
  const isPlaceholder = (item) => (item.url || item.pendingUrl) === PLACEHOLDER_URL || (placeholders.includes(item.id) && (item.url || item.pendingUrl) === panelUrl);
  if (!sourceTabs.some(isPlaceholder)) {
    const placeholder = await chrome.tabs.create({ windowId: tab.windowId, url: PLACEHOLDER_URL, active: false });
    placeholders.push(placeholder.id);
    await chrome.storage.session.set({ placeholders });
  }
  await chrome.tabs.move(tab.id, { windowId, index: -1 });
  if (tab.active) {
    const remaining = await chrome.tabs.query({ windowId: tab.windowId });
    const recent = remaining.filter((item) => !isPlaceholder(item)).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
    if (recent) await chrome.tabs.update(recent.id, { active: true });
  }
}

async function activateTab(tab, windowId, shift = false) {
  // mover entre ventanas desfija la pestaña: una fijada se visita donde está
  const stay = shift || tab.pinned;
  if (!stay) await moveSafely(tab, windowId);
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(stay ? tab.windowId : windowId, { focused: true });
}

function updateTabs(command) {
  return queuePinWork(async () => {
    if (command.op === 'order' || command.op === 'reorder') {
      const { tabOrder = [] } = await chrome.storage.session.get('tabOrder');
      let next;
      if (command.op === 'order') {
        if (!Array.isArray(command.ids) || !command.ids.every(Number.isInteger)) throw new Error('Invalid tab order');
        next = reconcileOrder(tabOrder, [...tabOrder, ...command.ids].map((id) => ({ id })));
      } else {
        if (!Number.isInteger(command.tabId) || (command.beforeId !== null && !Number.isInteger(command.beforeId))) throw new Error('Invalid tab order');
        next = moveInOrder(tabOrder, command.tabId, command.beforeId);
      }
      if (next.length !== tabOrder.length || next.some((id, i) => id !== tabOrder[i])) await chrome.storage.session.set({ tabOrder: next });
      return { ok: true, order: next };
    }
    if (!Number.isInteger(command.tabId)) throw new Error('Invalid tab');
    const tab = await chrome.tabs.get(command.tabId);
    if (command.op === 'newWindow') {
      if ((await chrome.tabs.query({ windowId: tab.windowId })).length < 2) throw new Error('Cannot move the only tab to a new window');
      await chrome.windows.create({ tabId: tab.id });
      return { ok: true };
    }
    if (!Number.isInteger(command.windowId)) throw new Error('Invalid window');
    if (command.op === 'activate') await activateTab(tab, command.windowId, command.shift === true);
    else if (command.op === 'move') await moveSafely(tab, command.windowId);
    else throw new Error('Invalid tab operation');
    return { ok: true };
  });
}

function rememberPinUrl(pinUrls, id, url) {
  const next = normalizeUrl(url) ? url : undefined;
  if (pinUrls[id] === next) return false;
  if (next === undefined) delete pinUrls[id];
  else pinUrls[id] = next;
  return true;
}

async function resolvePins(pins, pinTabs, pinUrls, currentWindowId) {
  const tabs = (await chrome.tabs.query({ windowType: 'normal' })).filter((tab) => !tab.incognito);
  const ids = [...new Set(tabs.map((tab) => tab.windowId))];
  const windows = ids.map((id) => ({ id, type: 'normal', tabs: tabs.filter((tab) => tab.windowId === id) }));
  return { tabs, pins: buildView(windows, pins, { currentWindowId, emptyTitle: '', pinTabs, pinUrls }).pins };
}

function updatePins(command) {
  return queuePinWork(async () => {
    const { pins = [], pinUrls = {} } = await chrome.storage.local.get(['pins', 'pinUrls']);
    const { pinTabs = {} } = await chrome.storage.session.get('pinTabs');
    let sessionChanged = false;
    let urlsChanged = false;
    let updated;
    let settings;
    for (const id of Object.keys(pinTabs)) {
      if (!pins.some((pin) => pin.id === id)) { delete pinTabs[id]; sessionChanged = true; }
    }
    const result = { ok: true };
    if (['remove', 'move', 'step'].includes(command.op) && typeof command.id !== 'string') throw new Error('Invalid pin ID');
    switch (command.op) {
      case 'add': {
        if (typeof command.tab?.url !== 'string' || (command.tab.title !== undefined && typeof command.tab.title !== 'string') || (command.tab.favIconUrl !== undefined && typeof command.tab.favIconUrl !== 'string')) throw new Error('Invalid pin');
        if (Number.isInteger(command.tab.id) && Object.values(pinTabs).includes(command.tab.id)) break;
        const current = Number.isInteger(command.tab.id) ? await chrome.tabs.get(command.tab.id) : command.tab;
        const tab = { ...current, url: current.url || current.pendingUrl || '' };
        updated = addPin(pins, tab, crypto.randomUUID());
        if (updated !== pins && Number.isInteger(tab.id)) {
          const id = updated.at(-1).id;
          pinTabs[id] = tab.id;
          urlsChanged = rememberPinUrl(pinUrls, id, tab.url || tab.pendingUrl);
          sessionChanged = true;
        }
        break;
      }
      case 'remove':
        updated = removePin(pins, command.id);
        urlsChanged = rememberPinUrl(pinUrls, command.id);
        if (Object.hasOwn(pinTabs, command.id)) {
          delete pinTabs[command.id];
          sessionChanged = true;
        }
        break;
      case 'move':
        if (command.beforeId !== null && typeof command.beforeId !== 'string') throw new Error('Invalid destination');
        updated = movePin(pins, command.id, command.beforeId);
        break;
      case 'step': {
        if (command.step !== -1 && command.step !== 1) throw new Error('Invalid pin step');
        const index = pins.findIndex((pin) => pin.id === command.id);
        const target = index + command.step;
        result.position = index >= 0 && target >= 0 && target < pins.length ? target + 1 : 0;
        updated = result.position ? movePin(pins, command.id, command.step < 0 ? pins[target].id : (pins[index + 2]?.id ?? null)) : pins;
        break;
      }
      case 'reconcile': {
        if (!Array.isArray(command.matches)) throw new Error('Invalid pin matches');
        const candidates = await resolvePins(pins, pinTabs, pinUrls);
        for (const item of command.matches) {
          const pin = candidates.pins.find((entry) => entry.id === item.id);
          if (!pin || pin.openTabId !== item.tabId || Object.hasOwn(pinTabs, pin.id) || Object.values(pinTabs).includes(item.tabId)) continue;
          const snapshot = candidates.tabs.find((entry) => entry.id === item.tabId);
          const tab = await chrome.tabs.get(item.tabId).catch(() => null);
          if (tab && (tab.url || tab.pendingUrl) === (snapshot?.url || snapshot?.pendingUrl)) {
            pinTabs[pin.id] = tab.id;
            urlsChanged = rememberPinUrl(pinUrls, pin.id, tab.url || tab.pendingUrl) || urlsChanged;
            sessionChanged = true;
          }
        }
        break;
      }
      case 'open': {
        const pin = pins.find((item) => item.id === command.id);
        if (!pin || !Number.isInteger(command.windowId)) throw new Error('Invalid pin or window');
        let tab;
        const pendingId = pendingPinTabs.get(pin.id);
        if (Number.isInteger(pendingId) && !Number.isInteger(pinTabs[pin.id]) && !Object.entries(pinTabs).some(([id, tabId]) => id !== pin.id && tabId === pendingId)) {
          tab = await chrome.tabs.get(pendingId).catch(() => null);
          if (tab) { pinTabs[pin.id] = tab.id; sessionChanged = true; }
          else pendingPinTabs.delete(pin.id);
        }
        const tabId = pinTabs[pin.id];
        if (Number.isInteger(tabId)) tab = await chrome.tabs.get(tabId);
        if (!Object.hasOwn(pinTabs, pin.id)) {
          const candidates = await resolvePins(pins, pinTabs, pinUrls, command.windowId);
          const candidateId = candidates.pins.find((item) => item.id === pin.id)?.openTabId;
          if (Number.isInteger(candidateId)) {
            const snapshot = candidates.tabs.find((item) => item.id === candidateId);
            tab = await chrome.tabs.get(candidateId).catch(() => null);
            if (!tab || (tab.url || tab.pendingUrl) !== (snapshot?.url || snapshot?.pendingUrl)) throw new Error(chrome.i18n.getMessage('pinChanged'));
            pinTabs[pin.id] = tab.id;
            sessionChanged = true;
          } else if (pinMatches(pin, pinUrls[pin.id], candidates.tabs.filter((item) => !Object.values(pinTabs).includes(item.id)),
            (item, url) => matchPin({ ...pin, url }, [{ ...item, url: item.url || item.pendingUrl }], command.windowId)).length) {
            throw new Error(chrome.i18n.getMessage('pinAmbiguous'));
          }
        }
        if (!tab) {
          tab = await chrome.tabs.create({ url: pin.url, windowId: command.windowId });
          pinTabs[pin.id] = tab.id;
          sessionChanged = true;
        } else {
          await activateTab(tab, command.windowId, command.shift === true);
        }
        urlsChanged = rememberPinUrl(pinUrls, pin.id, tab.url || tab.pendingUrl) || urlsChanged;
        result.tabId = tab.id;
        break;
      }
      case 'import': {
        const backup = parseBackup(command.text, globalThis.ztsSettings.normalizeSettings);
        if (!backup) throw new Error('Invalid backup');
        updated = backup.pins.reduce((list, pin) => addPin(list, pin, crypto.randomUUID()), pins);
        settings = backup.settings;
        result.added = updated.length - pins.length;
        break;
      }
      default:
        throw new Error('Invalid pin operation');
    }
    if (command.op === 'open' && sessionChanged) {
      try {
        await chrome.storage.session.set({ pinTabs });
      } catch (error) {
        pendingPinTabs.set(command.id, result.tabId);
        if (urlsChanged) await chrome.storage.local.set({ pinUrls });
        throw error;
      }
      pendingPinTabs.delete(command.id);
      sessionChanged = false;
    }
    const changes = {};
    if (updated && updated !== pins) changes.pins = updated;
    if (settings) { changes.pins = updated; changes.settings = settings; }
    if (urlsChanged) changes.pinUrls = pinUrls;
    if (Object.keys(changes).length) await chrome.storage.local.set(changes);
    if (command.op === 'remove') pendingPinTabs.delete(command.id);
    if (sessionChanged) {
      await chrome.storage.session.set({ pinTabs });
      for (const [id, tabId] of Object.entries(pinTabs)) {
        if (Number.isInteger(tabId)) pendingPinTabs.delete(id);
      }
    }
    return result;
  });
}

function updatePinTab(removedId, replacementId) {
  return queuePinWork(async () => {
    for (const [id, tabId] of pendingPinTabs) {
      if (tabId !== removedId) continue;
      if (Number.isInteger(replacementId)) pendingPinTabs.set(id, replacementId);
      else pendingPinTabs.delete(id);
    }
    const { pinTabs = {}, tabOrder = [], placeholders = [] } = await chrome.storage.session.get(['pinTabs', 'tabOrder', 'placeholders']);
    const affected = Object.keys(pinTabs).filter((id) => pinTabs[id] === removedId);
    for (const id of affected) pinTabs[id] = replacementId;
    const update = {};
    if (affected.length) update.pinTabs = pinTabs;
    if (tabOrder.includes(removedId)) update.tabOrder = [...new Set(tabOrder.map((id) => id === removedId ? replacementId : id).filter(Number.isInteger))];
    if (placeholders.includes(removedId)) update.placeholders = placeholders.filter((id) => id !== removedId);
    if (Object.keys(update).length) await chrome.storage.session.set(update);
    if (affected.length && Number.isInteger(replacementId)) {
      const tab = await chrome.tabs.get(replacementId).catch(() => null);
      if (tab) {
        const { pinUrls = {} } = await chrome.storage.local.get('pinUrls');
        let urlsChanged = false;
        for (const id of affected) urlsChanged = rememberPinUrl(pinUrls, id, tab.url || tab.pendingUrl) || urlsChanged;
        if (urlsChanged) await chrome.storage.local.set({ pinUrls });
      }
    }
  });
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (typeof change.url !== 'string') return;
  return queuePinWork(async () => {
    const { pinTabs = {} } = await chrome.storage.session.get('pinTabs');
    const id = Object.keys(pinTabs).find((pinId) => pinTabs[pinId] === tabId);
    if (!id) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    const { pinUrls = {} } = await chrome.storage.local.get('pinUrls');
    if (rememberPinUrl(pinUrls, id, tab.url || tab.pendingUrl)) await chrome.storage.local.set({ pinUrls });
  }).catch(console.error);
});

chrome.tabs.onAttached.addListener((tabId) => chrome.tabs.sendMessage(tabId, 'zts:relocated').catch(() => {}));
chrome.tabs.onRemoved.addListener((tabId) => updatePinTab(tabId, null));
chrome.tabs.onReplaced.addListener((addedId, removedId) => updatePinTab(removedId, addedId));

let overlayQueue = Promise.resolve();
function updateOverlays(action) {
  const next = overlayQueue.then(async () => {
    const { overlays = {}, overlayQueries = {}, overlayFocus = {} } = await chrome.storage.session.get(['overlays', 'overlayQueries', 'overlayFocus']);
    const result = await action(overlays, overlayQueries, overlayFocus);
    await chrome.storage.session.set({ overlays, overlayQueries, overlayFocus });
    return result;
  });
  overlayQueue = next.catch(console.error);
  return next;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.tabs) {
    updateTabs(message.tabs).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message?.pins) {
    updatePins(message.pins).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message === 'zts:window') return sendResponse(sender.tab?.windowId);
  if (!message?.overlay || !sender.tab) return;
  const { id, windowId, active } = sender.tab;
  updateOverlays(async (overlays, queries, focus) => {
    if (message.overlay === 'open' && active) {
      overlays[windowId] = id;
      if (message.focused === true) focus[windowId] = true;
    }
    if (message.overlay === 'closed' && overlays[windowId] === id) {
      delete overlays[windowId];
      delete queries[windowId];
      delete focus[windowId];
    }
    if (message.overlay === 'focus' && overlays[windowId] === id && typeof message.focused === 'boolean') focus[windowId] = message.focused;
    if (overlays[windowId] === id && message.overlay === 'query' && typeof message.query === 'string') queries[windowId] = message.query;
    if (message.overlay === 'query-read') return overlays[windowId] === id ? (queries[windowId] ?? '') : '';
    if (message.overlay === 'ready' && active && overlays[windowId] === id) {
      await chrome.tabs.sendMessage(id, focus[windowId] ? 'zts:reveal-focus' : 'zts:reveal').catch(() => {});
    }
  }).then((result) => sendResponse(result ?? true), () => sendResponse(false));
  return true;
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => updateOverlays(async (overlays, _queries, focus) => {
  const previous = overlays[windowId];
  if (previous === undefined) return;
  overlays[windowId] = tabId;
  if (previous !== tabId) await chrome.tabs.sendMessage(previous, 'zts:conceal').catch(() => {});
  await chrome.tabs.sendMessage(tabId, focus[windowId] ? 'zts:reveal-focus' : 'zts:reveal').catch(() => {});
}));

chrome.windows.onRemoved.addListener((windowId) => updateOverlays((overlays, queries, focus) => { delete overlays[windowId]; delete queries[windowId]; delete focus[windowId]; }));

// Al instalar o recargar la extensión las pestañas abiertas conservan un script huérfano: se reemplaza sin recargarlas
// (no en chrome_update: ahí los scripts siguen vivos y quedarían dos copias)
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== 'install' && reason !== 'update') return;
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.allSettled(tabs.map((tab) => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: OVERLAY_FILES })));
});

// El atajo abre el panel de borde de la pestaña activa; donde no hay (chrome://, sitio desactivado) cae al side panel.
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-panel' || !tab) return;
  const shown = await chrome.tabs.sendMessage(tab.id, 'zts:toggle').catch(() => false);
  if (!shown && chrome.sidePanel) await chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
});
