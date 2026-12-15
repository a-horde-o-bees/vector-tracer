// Dragging layers in the target selector's list, with @dnd-kit/dom. Each layer that can move is a block: its row
// and the cut-outs nested under it, which move with it. A block is dragged by its row's handle (mouse, touch or
// pen; see ./drag.js for when a drag starts) and a line shows the gap it will be dropped into; only gaps between
// blocks are offered, so nothing lands between a shape and its cut-outs. With the keyboard, Space or Enter on a
// handle picks the block up, ↑ and ↓ move the line one gap, Space or Enter drops it there and Escape cancels.
import { Accessibility, AutoScroller, Cursor, DragDropManager, Draggable, Feedback, PreventSelection } from '@dnd-kit/dom';
import { configure } from '@dnd-kit/abstract';
import { RestrictToVerticalAxis } from '@dnd-kit/abstract/modifiers';
import { DRAG_SENSORS } from './drag.js';

// list: the scrolling list element; name(o): what a layer is called; onDrop(o, to): put o at position `to` of the
// blocks (top first, o left out); onEnd(o, keyboard): a drag of o ended (dropped or not)
export function layerDrag(list, { name, onDrop, onEnd = () => {} }) {
  let blocks = [], objs = [], drags = [], cur = null;
  const line = document.createElement('div'); line.className = 'dropline'; line.setAttribute('aria-hidden', 'true');
  const where = to => !cur ? '' : to === 0 ? 'at the top' : `under ${name(objs[cur.others[to - 1]])}`;
  const seen = new WeakSet();
  // the gap the drag points at: under every other block whose middle is above the pointer (keyboard: one gap a key)
  function track(event) {
    if (!cur || seen.has(event)) return; seen.add(event);
    if (cur.keyboard) {
      event.preventDefault();   // the line moves, not the block
      const dy = event.by ? event.by.y : event.to ? event.to.y - cur.y0 : 0; if (!dy) return;
      cur.to = Math.min(Math.max(cur.to + Math.sign(dy), 0), cur.others.length);
    } else {
      const y = event.to ? event.to.y : manager.dragOperation.position.current.y;
      let to = 0; cur.others.forEach((b, i) => { const r = blocks[b].getBoundingClientRect(); if (r.top + r.height / 2 < y) to = i + 1; });
      cur.to = to;
    }
    place();
  }
  function place() {   // the line in the gap above block `to` (or under the last one); none where the block already is
    if (!cur || cur.to === cur.from) { line.hidden = true; return; }
    const lr = list.getBoundingClientRect(), O = cur.others;
    const y = cur.to < O.length ? blocks[O[cur.to]].getBoundingClientRect().top - 2 : blocks[O[O.length - 1]].getBoundingClientRect().bottom;
    line.style.top = `${Math.round(y - lr.top - list.clientTop + list.scrollTop)}px`; line.hidden = false;
    if (line.parentNode !== list) list.appendChild(line);
  }
  const manager = new DragDropManager({
    sensors: DRAG_SENSORS,
    modifiers: [RestrictToVerticalAxis],
    plugins: [
      configure(Accessibility, {
        announcements: {
          dragstart: () => cur ? `Picked up ${name(objs[cur.from])}. Use the up and down arrow keys to choose where it goes.` : undefined,
          dragmove: e => { track(e); return cur && cur.keyboard ? (cur.to === cur.from ? 'Where it was.' : `Goes ${where(cur.to)}.`) : undefined; },
          dragend: e => !cur ? undefined : e.canceled || cur.to === cur.from ? `${name(objs[cur.from])} stays where it was.` : `${name(objs[cur.from])} dropped ${where(cur.to)}.`,
        },
        screenReaderInstructions: { draggable: 'To change the layer order, press Space or Enter, use the up and down arrow keys to choose where it goes, then Space or Enter to drop it there, or Escape to cancel. The arrow keys alone move it one layer.' },
      }),
      AutoScroller, Cursor, Feedback.configure({ dropAnimation: null }), PreventSelection,
    ],
  });
  manager.monitor.addEventListener('dragstart', e => {
    const from = +e.operation.source.id;
    cur = { from, to: from, others: blocks.map((_, i) => i).filter(i => i !== from), keyboard: e.nativeEvent instanceof KeyboardEvent || e.operation.activatorEvent instanceof KeyboardEvent, y0: 0 };
    list.classList.add('dragging');
    place();
  });
  manager.monitor.addEventListener('dragmove', track);
  manager.monitor.addEventListener('dragend', e => {
    const c = cur; cur = null; line.hidden = true; line.remove(); list.classList.remove('dragging');
    // after the library has put the block back: then the list is drawn again in its new order
    setTimeout(() => { const o = c && objs[c.from]; if (c && !e.canceled && c.to !== c.from) onDrop(o, c.to); onEnd(o, !!(c && c.keyboard)); }, 0);
  });
  return {
    // the blocks as listed (top first) and their layers; each block's handle is its first `.handle`
    bind(els, os) {
      for (const d of drags) d.destroy();
      blocks = els; objs = os;
      drags = els.map((el, i) => new Draggable({ id: String(i), element: el, handle: el.querySelector('.handle') }, manager));
    },
    get dragging() { return !!cur || manager.dragOperation.status.dragging; },
  };
}
