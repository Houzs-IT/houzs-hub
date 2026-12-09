import type { ReactNode } from "react";
import { AnimatePresence, useDragControls } from "motion/react";
import * as motion from "motion/react-m";
import { X } from "lucide-react";
import { BACKDROP_TRANSITION, PANEL_TRANSITION, isDismissDrag } from "../../lib/motion-presets";

type CalendarFilterSheetProps = {
  isShown: boolean;
  onClose: () => void;
  query: string;
  onQueryChange: (value: string) => void;
  children: ReactNode;
};

export function CalendarFilterSheet({ isShown, onClose, query, onQueryChange, children }: CalendarFilterSheetProps) {
  const filterSheetDrag = useDragControls();
  return (
    <>
      <AnimatePresence>
        {isShown && (
          <motion.div key="filters-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={BACKDROP_TRANSITION}
            className="fixed inset-0 z-40 bg-black/40" onClick={onClose} />
        )}
      </AnimatePresence>
      <motion.aside aria-label="Calendar filters" initial={false}
        animate={isShown ? { y: 0, display: "flex" } : { y: "100%", transitionEnd: { display: "none" } }}
        transition={PANEL_TRANSITION}
        drag={isShown ? "y" : false} dragListener={false} dragControls={filterSheetDrag}
        dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 1 }} dragMomentum={false}
        onDragEnd={(_event, drag) => isDismissDrag(drag.offset.y, drag.velocity.y) && onClose()}
        className="fixed inset-x-0 bottom-0 z-50 hidden max-h-[85dvh] flex-col gap-3.5 overflow-auto overscroll-contain rounded-t-2xl bg-surface p-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl lg:!hidden">
        <div className="-mx-4 flex touch-none flex-col px-4" onPointerDown={(event) => filterSheetDrag.start(event)}>
          <span className="mx-auto mb-1 h-1 w-10 rounded-full bg-border" aria-hidden="true" />
          <div className="flex items-center justify-between">
            <h2 className="text-title-lg font-semibold text-ink">Filters</h2>
            <button type="button" aria-label="Close filters" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={onClose}><X size={20} /></button>
          </div>
        </div>
        <input aria-label="Search meetings" placeholder="Search meetings" className="h-11 w-full flex-none rounded-full border border-border bg-surface-2 px-4 text-title-lg sm:hidden" value={query} onChange={(event) => onQueryChange(event.target.value)} />
        {children}
      </motion.aside>
    </>
  );
}
