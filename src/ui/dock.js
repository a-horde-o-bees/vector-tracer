// The page's frames: the artwork and the Source, Shapes and Export panels, laid out with dockview-core.
// The artwork is the main area: it has no tab, nothing can be dropped into it as a tab, and it keeps at least
// 40% of the width and height. The panels start as three tabs in one group on the right (as the page looked before
// it used dockview); a tab can be dragged to the left, the bottom, beside another panel or between them, and the
// dividers resize. The arrangement is kept in the browser (vector-tracer:layout); "Reset layout" puts it back. Panels
// cannot be closed (no close button, Delete on a tab does nothing) and there are no floating windows. On a narrow
// screen (under 700 px) the arrangement is fixed: the artwork on top, the panels as tabs below, no docking.
import { createDockview } from 'dockview-core';

export const NARROW = 700;
const KEY = 'vector-tracer:layout', OLD_KEY = 'vector-tracer:panel';
const PANELS = [['source', 'Source'], ['shapes', 'Shapes'], ['export', 'Export']];
const IDS = ['art', ...PANELS.map(p => p[0])];
const THEME = { name: 'svgtracer', className: 'dv-theme-app', colorScheme: 'light', dndOverlayMounting: 'absolute', dndPanelOverlay: 'group', dndTabIndicator: 'line', tabGroupIndicator: 'none', tabAnimation: 'none' };

// parts: { art: element, source: element, shapes: element, export: element }
export function createDock(root, parts, { onTab = () => {}, onLayout = () => {} } = {}) {
  const parking = document.createElement('div'); parking.hidden = true; parking.className = 'parked'; document.body.appendChild(parking);
  for (const id of IDS) parking.appendChild(parts[id]);
  // each panel's content: a host dockview attaches and detaches; the part itself goes back to a hidden place in the
  // document while its tab is not shown, so the page can always find its elements (and keeps their state)
  const hosts = new Map();
  const content = id => {
    const host = document.createElement('div'); host.className = id === 'art' ? 'dhost art' : 'dhost panelbody'; host.dataset.panel = id;
    let top = 0;
    const r = {
      element: host,
      init() {},
      onShow() { host.appendChild(parts[id]); host.scrollTop = top; },
      onHide() { top = host.scrollTop; parking.appendChild(parts[id]); },
      dispose() { if (parts[id].parentElement === host) parking.appendChild(parts[id]); },
    };
    hosts.set(id, r); return r;
  };
  // a tab is just its title: no close button
  const tab = () => {
    const el = document.createElement('div'); el.className = 'ptab';
    return { element: el, init(p) { el.textContent = p.title; el.id = `tab-${p.api.id}`; } };
  };
  const api = createDockview(root, {
    theme: THEME, createComponent: o => content(o.id), defaultTabComponent: 'plain', createTabComponent: () => tab(),
    disableFloatingGroups: true, singleTabMode: 'default', getTabContextMenuItems: () => [], getTabGroupChipContextMenuItems: () => [],
    tabGroupAccent: 'off', closeEmptyGroups: true, scrollbars: 'native',
  });
  let narrow = null, building = false;
  const artGroup = () => api.getPanel('art') && api.getPanel('art').group;
  // the artwork: no tab, splits around it only, and at least 40% of the dock each way (so it stays the largest)
  let settled = null;
  function settle() {
    const g = artGroup(); if (!g || g === settled) return; settled = g;
    g.locked = true; g.header.hidden = true;
    g.api.setConstraints({ minimumWidth: () => Math.max(200, root.clientWidth * 0.4), minimumHeight: () => Math.max(160, root.clientHeight * 0.4) });
  }
  // dockview learns of a new window size from its own ResizeObserver, a frame later; a layout loaded or built right
  // after the window changed size (narrow <-> wide) must be laid out at the size the dock has now
  const fit = () => { if (root.clientWidth && root.clientHeight) api.layout(root.clientWidth, root.clientHeight, true); };
  function build(side) {   // the starting arrangement: the panels as tabs on one side of the artwork
    building = true;
    try {
      fit(); api.clear();
      api.addPanel({ id: 'art', component: 'art', title: 'Artwork' });
      const W = root.clientWidth || window.innerWidth, H = root.clientHeight || window.innerHeight;
      const dir = side === 'bottom' ? 'below' : side === 'left' ? 'left' : 'right';
      const size = side === 'bottom' ? { initialHeight: Math.round(Math.min(Math.max(H * 0.42, 200), H * 0.6)) } : { initialWidth: Math.round(Math.min(Math.max(400, W * 0.28), W * 0.45)) };
      api.addPanel({ id: 'source', component: 'source', title: 'Source', position: { referencePanel: 'art', direction: dir }, ...size });
      api.addPanel({ id: 'shapes', component: 'shapes', title: 'Shapes', position: { referencePanel: 'source', direction: 'within' } });
      api.addPanel({ id: 'export', component: 'export', title: 'Export', position: { referencePanel: 'source', direction: 'within' } });
      api.getPanel('source').api.setActive();
      settle();
    } finally { building = false; }
  }
  const valid = j => { try { const ids = Object.keys(j.panels || {}).sort().join(); return ids === [...IDS].sort().join(); } catch (e) { return false; } };
  function restore() {
    let saved = null; try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
    if (saved && valid(saved)) {
      building = true;
      try { fit(); api.fromJSON(saved); settle(); return; } catch (e) { /* a layout that no longer loads is dropped */ } finally { building = false; }
    }
    // the panel's side as the page kept it before it used dockview (right, left or bottom)
    let side = 'right'; try { side = (JSON.parse(localStorage.getItem(OLD_KEY) || '{}').anchor) || 'right'; } catch (e) {}
    build(side); save();
  }
  const save = () => { if (narrow || building) return; try { localStorage.setItem(KEY, JSON.stringify(api.toJSON())); localStorage.removeItem(OLD_KEY); } catch (e) {} };
  // a narrow screen: a fixed arrangement, the artwork over the panels, no docking
  function mode() {
    const n = window.innerWidth < NARROW;
    if (n === narrow) return;
    const active = activeTab();
    narrow = n;
    root.classList.toggle('narrow', n);
    api.updateOptions({ disableDnd: n });
    if (n) build('bottom'); else restore();
    if (active) show(active);
    onLayout();
  }
  function show(id) { const p = api.getPanel(id); if (p) p.api.setActive(); }
  // which panel tab is in front (in the group that holds Shapes, or the first that shows one)
  function activeTab() { for (const id of ['shapes', 'source', 'export']) { const p = api.getPanel(id); if (p && p.api.isVisible && p.group.activePanel === p) return id; } return null; }
  const visible = id => { const p = api.getPanel(id); return !!p && p.group.activePanel === p; };
  // nothing closes a panel; if one goes anyway, the starting arrangement comes back
  api.onDidRemovePanel(() => { if (!building) queueMicrotask(() => { if (!building && IDS.some(id => !api.getPanel(id))) { if (narrow) build('bottom'); else build('right'); save(); onLayout(); } }); });
  api.onDidLayoutChange(() => { if (!building) { settle(); save(); } onLayout(); });
  api.onDidActivePanelChange(e => { if (e && e.panel && e.panel.id !== 'art') onTab(e.panel.id); });
  // Delete or Backspace on a tab would close it
  root.addEventListener('keydown', e => { if ((e.key === 'Delete' || e.key === 'Backspace') && e.target.closest && e.target.closest('.dv-tab')) { e.preventDefault(); e.stopPropagation(); } }, true);
  window.addEventListener('resize', mode);
  mode();
  return {
    api, show, visible,
    reset() { try { localStorage.removeItem(KEY); localStorage.removeItem(OLD_KEY); } catch (e) {} if (narrow) build('bottom'); else { build('right'); save(); } onLayout(); },
    get narrow() { return narrow; },
  };
}
