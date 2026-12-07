import type { Transition } from "motion/react";

export const PANEL_TRANSITION: Transition = { type: "tween", duration: 0.22, ease: [0.2, 0, 0, 1] };
export const BACKDROP_TRANSITION: Transition = { duration: 0.2 };

export const DISMISS_DRAG_PX = 80;
export const DISMISS_SPEED_PX_PER_S = 500;

export function isDismissDrag(offsetPx: number, speedPxPerS: number): boolean {
  return offsetPx > DISMISS_DRAG_PX || speedPxPerS > DISMISS_SPEED_PX_PER_S;
}
