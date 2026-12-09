import { animate, type MotionValue } from "motion/react";
import { useEffect, type RefObject } from "react";
import { DISMISS_SPEED_PX_PER_S, PANEL_TRANSITION } from "./motion-presets";

const SIDEBAR_ALWAYS_OPEN_PX = 1024;
const MOVE_SLOP_PX = 10;
// Board cards start a drag after a 350 ms hold; a finger that waits this long before moving is not a swipe.
const HOLD_BEFORE_MOVE_MS = 300;
const SNAP_SHARE_OF_WIDTH = 0.35;
// A finger that rests this long before lifting has no flick left in it.
const FLICK_MAX_REST_MS = 100;

type MenuDrag = {
  startX: number;
  startY: number;
  startedAtMs: number;
  wasOpen: boolean;
  widthPx: number;
  isTracking: boolean;
  lastX: number;
  lastAtMs: number;
  speedPxPerS: number;
};

function hasOwnSidewaysGesture(target: EventTarget | null): boolean {
  for (let element = target instanceof Element ? target : null; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    const canScrollBack = (style.overflowX === "auto" || style.overflowX === "scroll") && element.scrollLeft > 0;
    if (canScrollBack || style.touchAction === "none" || element.hasAttribute("data-own-swipe")) return true;
  }
  return false;
}

function shouldEndOpen(drag: MenuDrag, menuXPx: number, endedAtMs: number): boolean {
  const speedPxPerS = endedAtMs - drag.lastAtMs > FLICK_MAX_REST_MS ? 0 : drag.speedPxPerS;
  const openShare = (drag.widthPx + menuXPx) / drag.widthPx;
  if (drag.wasOpen) return !(speedPxPerS < -DISMISS_SPEED_PX_PER_S || 1 - openShare > SNAP_SHARE_OF_WIDTH);
  return speedPxPerS > DISMISS_SPEED_PX_PER_S || openShare > SNAP_SHARE_OF_WIDTH;
}

export function useSwipeMenu(
  isOpen: boolean,
  setIsOpen: (isOpen: boolean) => void,
  menuX: MotionValue<number>,
  sidebarRef: RefObject<HTMLElement | null>,
  closedXPx: number,
): void {
  useEffect(() => {
    let drag: MenuDrag | null = null;

    const handleTouchStart = (event: TouchEvent): void => {
      const touch = event.touches[0];
      const widthPx = sidebarRef.current?.offsetWidth ?? 0;
      const canSwipe = touch && widthPx > 0 && event.touches.length === 1 && window.innerWidth < SIDEBAR_ALWAYS_OPEN_PX && !hasOwnSidewaysGesture(event.target);
      drag = canSwipe
        ? { startX: touch.clientX, startY: touch.clientY, startedAtMs: event.timeStamp, wasOpen: isOpen, widthPx, isTracking: false, lastX: touch.clientX, lastAtMs: event.timeStamp, speedPxPerS: 0 }
        : null;
    };

    const handleTouchMove = (event: TouchEvent): void => {
      const touch = event.touches[0];
      const sidebar = sidebarRef.current;
      if (!drag || !touch || !sidebar) return;
      const distanceX = touch.clientX - drag.startX;
      if (!drag.isTracking) {
        if (Math.hypot(distanceX, touch.clientY - drag.startY) < MOVE_SLOP_PX) return;
        const isHorizontal = Math.abs(distanceX) > Math.abs(touch.clientY - drag.startY);
        const isTowardOtherState = drag.wasOpen ? distanceX < 0 : distanceX > 0;
        if (event.timeStamp - drag.startedAtMs > HOLD_BEFORE_MOVE_MS || !isHorizontal || !isTowardOtherState) {
          drag = null;
          return;
        }
        drag.isTracking = true;
        menuX.stop();
        sidebar.style.visibility = "visible";
      }
      const restingXPx = drag.wasOpen ? 0 : -drag.widthPx;
      menuX.set(Math.min(0, Math.max(closedXPx, restingXPx + distanceX)));
      const elapsedMs = event.timeStamp - drag.lastAtMs;
      if (elapsedMs > 0) drag.speedPxPerS = ((touch.clientX - drag.lastX) / elapsedMs) * 1000;
      drag.lastX = touch.clientX;
      drag.lastAtMs = event.timeStamp;
    };

    const handleTouchEnd = (event: TouchEvent): void => {
      const finishedDrag = drag;
      drag = null;
      if (!finishedDrag?.isTracking) return;
      const isEndingOpen = shouldEndOpen(finishedDrag, menuX.get(), event.timeStamp);
      if (isEndingOpen !== finishedDrag.wasOpen) {
        setIsOpen(isEndingOpen);
        return;
      }
      const restingXPx = finishedDrag.wasOpen ? 0 : closedXPx;
      animate(menuX, restingXPx, PANEL_TRANSITION).then(
        () => {
          // Snapped back shut: hide it again so its links leave the tab order.
          if (menuX.get() === closedXPx && sidebarRef.current) sidebarRef.current.style.visibility = "hidden";
        },
        () => undefined,
      );
    };

    document.addEventListener("touchstart", handleTouchStart, { passive: true });
    document.addEventListener("touchmove", handleTouchMove, { passive: true });
    document.addEventListener("touchend", handleTouchEnd, { passive: true });
    document.addEventListener("touchcancel", handleTouchEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", handleTouchStart);
      document.removeEventListener("touchmove", handleTouchMove);
      document.removeEventListener("touchend", handleTouchEnd);
      document.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [isOpen, setIsOpen, menuX, sidebarRef, closedXPx]);
}
