import type { HTMLMotionProps, Transition } from "motion/react";

export const PANEL_TRANSITION: Transition = { type: "tween", duration: 0.22, ease: [0.2, 0, 0, 1] };
export const BACKDROP_TRANSITION: Transition = { duration: 0.2 };

const SMOOTH_EASE = [0.22, 1, 0.36, 1] as const;

export const MENU_MOTION = {
  initial: { opacity: 0, scale: 0.98 },
  animate: { opacity: 1, scale: 1, pointerEvents: "auto", transition: { duration: 0.18, ease: SMOOTH_EASE } },
  exit: { opacity: 0, scale: 0.98, pointerEvents: "none", transition: { duration: 0.11, ease: "easeOut" } },
} satisfies HTMLMotionProps<"div">;

export const TOAST_MOTION = {
  layout: "position",
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 8, transition: { duration: 0.13, ease: "easeIn" } },
  transition: { type: "spring", duration: 0.45, bounce: 0.15 },
} satisfies HTMLMotionProps<"div">;

export const TAB_LINE_TRANSITION: Transition = { duration: 0.26, ease: SMOOTH_EASE };

const DIALOG_FADE_MS = 130;

// A dialog's words stay until it has faded, so it does not empty while still on screen.
export function afterDialogFades(clearDialog: () => void): void {
  setTimeout(clearDialog, DIALOG_FADE_MS);
}

export const DISMISS_DRAG_PX = 80;
export const DISMISS_SPEED_PX_PER_S = 500;

export function isDismissDrag(offsetPx: number, speedPxPerS: number): boolean {
  return offsetPx > DISMISS_DRAG_PX || speedPxPerS > DISMISS_SPEED_PX_PER_S;
}
