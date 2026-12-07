import { useEffect } from "react";

const MIN_SWIPE_PX = 60;
const HORIZONTAL_RATIO = 1.5;
const SIDEBAR_ALWAYS_OPEN_PX = 1024;
const MOVE_SLOP_PX = 10;
// Board cards start a drag after a 350 ms hold; a finger that waits this long before moving is not a swipe.
const HOLD_BEFORE_MOVE_MS = 300;

function hasOwnSidewaysGesture(target: EventTarget | null): boolean {
  for (let element = target instanceof Element ? target : null; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    const canScrollBack = (style.overflowX === "auto" || style.overflowX === "scroll") && element.scrollLeft > 0;
    if (canScrollBack || style.touchAction === "none" || element.hasAttribute("data-own-swipe")) return true;
  }
  return false;
}

export function useSwipeMenu(isOpen: boolean, setIsOpen: (isOpen: boolean) => void): void {
  useEffect(() => {
    let swipeStart: { x: number; y: number; startedAtMs: number; hasMoved: boolean } | null = null;

    const handleTouchStart = (event: TouchEvent): void => {
      const touch = event.touches[0];
      const canSwipe = touch && event.touches.length === 1 && window.innerWidth < SIDEBAR_ALWAYS_OPEN_PX && !hasOwnSidewaysGesture(event.target);
      swipeStart = canSwipe ? { x: touch.clientX, y: touch.clientY, startedAtMs: event.timeStamp, hasMoved: false } : null;
    };
    const handleTouchMove = (event: TouchEvent): void => {
      const touch = event.touches[0];
      if (!swipeStart || swipeStart.hasMoved || !touch) return;
      if (Math.hypot(touch.clientX - swipeStart.x, touch.clientY - swipeStart.y) < MOVE_SLOP_PX) return;
      swipeStart = event.timeStamp - swipeStart.startedAtMs > HOLD_BEFORE_MOVE_MS ? null : { ...swipeStart, hasMoved: true };
    };
    const handleTouchEnd = (event: TouchEvent): void => {
      const touch = event.changedTouches[0];
      if (!swipeStart || !touch) return;
      const distanceX = touch.clientX - swipeStart.x;
      const isSideways = Math.abs(distanceX) >= MIN_SWIPE_PX && Math.abs(distanceX) > HORIZONTAL_RATIO * Math.abs(touch.clientY - swipeStart.y);
      swipeStart = null;
      if (isSideways && !isOpen && distanceX > 0) setIsOpen(true);
      if (isSideways && isOpen && distanceX < 0) setIsOpen(false);
    };
    const cancelSwipe = (): void => {
      swipeStart = null;
    };

    document.addEventListener("touchstart", handleTouchStart, { passive: true });
    document.addEventListener("touchmove", handleTouchMove, { passive: true });
    document.addEventListener("touchend", handleTouchEnd, { passive: true });
    document.addEventListener("touchcancel", cancelSwipe, { passive: true });
    return () => {
      document.removeEventListener("touchstart", handleTouchStart);
      document.removeEventListener("touchmove", handleTouchMove);
      document.removeEventListener("touchend", handleTouchEnd);
      document.removeEventListener("touchcancel", cancelSwipe);
    };
  }, [isOpen, setIsOpen]);
}
