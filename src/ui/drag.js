// Dragging with @dnd-kit/dom: the sensors, as in the owner's other project (mind-meld's lib/drag.ts). A drag by a
// control that is also clicked only starts once the pointer moves 5 px (so clicks still work); on a touch screen a
// finger held still for 250 ms picks it up (so a swipe still scrolls). The keyboard: Space or Enter picks up and
// drops, the arrow keys move, Escape cancels.
import { KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';

export const DRAG_SENSORS = [
  PointerSensor.configure({
    activationConstraints: event => event.pointerType === 'touch'
      ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
      : [new PointerActivationConstraints.Distance({ value: 5 })],
  }),
  KeyboardSensor,
];
