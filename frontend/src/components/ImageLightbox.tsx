import { Maximize, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const ZOOM_STEP = 1.25;
const TAP_ZOOM = 2.5;

type View = { scale: number; x: number; y: number };
const FIT: View = { scale: 1, x: 0, y: 0 };

export default function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const [view, setView] = useState<View>(FIT);
  // Counts up without wrapping so every turn animates clockwise.
  const [quarterTurns, setQuarterTurns] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  // The parent re-renders on every ticket poll; a ref keeps the key listener from re-binding.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  function zoomBy(factor: number, pointX = 0, pointY = 0) {
    setView((previousView) => {
      const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, previousView.scale * factor));
      if (scale === MIN_ZOOM) return FIT;
      const ratio = scale / previousView.scale;
      return { scale, x: pointX - (pointX - previousView.x) * ratio, y: pointY - (pointY - previousView.y) * ratio };
    });
  }

  function fromCentre(clientX: number, clientY: number) {
    const rect = overlayRef.current!.getBoundingClientRect();
    return [clientX - rect.left - rect.width / 2, clientY - rect.top - rect.height / 2] as const;
  }

  useEffect(() => {
    const overlay = overlayRef.current!;
    const previousFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();

    // React's wheel listener is passive, so it cannot stop the page (or browser) zooming.
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
      zoomBy(Math.exp(-delta * 0.002), ...fromCentre(event.clientX, event.clientY));
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onCloseRef.current();
      else if (event.key === "+" || event.key === "=") zoomBy(ZOOM_STEP);
      else if (event.key === "-") zoomBy(1 / ZOOM_STEP);
      else if (event.key === "0") setView(FIT);
      else if (event.key === "r" || event.key === "R") setQuarterTurns((turns) => turns + 1);
      else if (event.key === "Tab") {
        const buttons = [...overlay.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const edge = event.shiftKey ? buttons[0] : buttons[buttons.length - 1];
        if (document.activeElement === edge || !overlay.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? buttons[buttons.length - 1] : buttons[0]).focus();
        }
      }
    }
    overlay.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKey);
    return () => {
      overlay.removeEventListener("wheel", onWheel);
      document.removeEventListener("keydown", onKey);
      previousFocus?.focus();
    };
  }, []);

  function startDrag(event: PointerEvent<HTMLImageElement>) {
    if (view.scale === MIN_ZOOM) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragFrom.current = { x: event.clientX, y: event.clientY };
    setIsDragging(true);
  }
  function moveDrag(event: PointerEvent<HTMLImageElement>) {
    const from = dragFrom.current;
    if (!from) return;
    dragFrom.current = { x: event.clientX, y: event.clientY };
    setView((previousView) => ({ ...previousView, x: previousView.x + event.clientX - from.x, y: previousView.y + event.clientY - from.y }));
  }
  function endDrag() {
    dragFrom.current = null;
    setIsDragging(false);
  }

  const isZoomed = view.scale > MIN_ZOOM;
  const isSideways = quarterTurns % 2 === 1;
  const control =
    "grid h-10 w-10 place-items-center rounded-md text-white/85 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent";

  return createPortal(
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="fixed inset-0 z-[60] grid place-content-center place-items-center overflow-hidden bg-black/80 backdrop-blur-sm"
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        onClick={(event) => !isZoomed && zoomBy(TAP_ZOOM, ...fromCentre(event.clientX, event.clientY))}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${quarterTurns * 90}deg)` }}
        className={`${isSideways ? "max-h-[92vw] max-w-[85dvh]" : "max-h-[85dvh] max-w-[92vw]"} touch-none select-none object-contain ${
          isZoomed ? (isDragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in"
        } ${isDragging ? "" : "transition-[transform,max-width,max-height] duration-150 ease-out motion-reduce:transition-none"}`}
      />

      <div className="absolute right-4 top-4 flex items-center gap-1 rounded-[10px] bg-black/60 p-1">
        <button className={control} onClick={() => zoomBy(1 / ZOOM_STEP)} disabled={!isZoomed} aria-label="Zoom out" title="Zoom out (-)">
          <ZoomOut className="h-5 w-5" />
        </button>
        <span className="w-12 text-center font-docno text-[12px] tabular-nums text-white/85">{Math.round(view.scale * 100)}%</span>
        <button className={control} onClick={() => zoomBy(ZOOM_STEP)} disabled={view.scale >= MAX_ZOOM} aria-label="Zoom in" title="Zoom in (+)">
          <ZoomIn className="h-5 w-5" />
        </button>
        <button className={control} onClick={() => setView(FIT)} disabled={!isZoomed} aria-label="Fit to screen" title="Fit to screen (0)">
          <Maximize className="h-5 w-5" />
        </button>
        <button className={control} onClick={() => setQuarterTurns((turns) => turns + 1)} aria-label="Rotate" title="Rotate (R)">
          <RotateCw className="h-5 w-5" />
        </button>
        <button ref={closeRef} className={control} onClick={onClose} aria-label="Close" title="Close (Esc)">
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="pointer-events-none absolute inset-x-4 bottom-4 truncate text-center text-[13px] text-white/80">{alt}</div>
    </div>,
    document.body,
  );
}
