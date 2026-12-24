import type { HTMLMotionProps, Transition } from "motion/react";

export const PANEL_TRANSITION: Transition = { type: "tween", duration: 0.22, ease: [0.2, 0, 0, 1] };
export const BACKDROP_TRANSITION: Transition = { duration: 0.2 };

const SMOOTH_EASE = [0.22, 1, 0.36, 1] as const;

export const DOCK_TRANSITION: Transition = { duration: 0.34, ease: [0.32, 0.72, 0, 1] };

export const MENU_MOTION = {
  initial: { opacity: 0, scale: 0.98 },
  animate: { opacity: 1, scale: 1, pointerEvents: "auto", transition: { duration: 0.18, ease: SMOOTH_EASE } },
  exit: { opacity: 0, scale: 0.98, pointerEvents: "none", transition: { duration: 0.11, ease: "easeOut" } },
} satisfies HTMLMotionProps<"div">;

export const TAB_LINE_TRANSITION: Transition = { duration: 0.26, ease: SMOOTH_EASE };

export const DISMISS_DRAG_PX = 80;
export const DISMISS_SPEED_PX_PER_S = 500;

export function isDismissDrag(offsetPx: number, speedPxPerS: number): boolean {
  return offsetPx > DISMISS_DRAG_PX || speedPxPerS > DISMISS_SPEED_PX_PER_S;
}
