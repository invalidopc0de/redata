import { useState } from 'react';
import { cn } from '@/lib/utils';

const KEYBOARD_STEP = 16;

interface SplitterProps {
  /** Accessible name, e.g. "Channel tree width". */
  label: string;
  /** Which side of the separator the resized panel sits on. */
  side: 'left' | 'right';
  width: number;
  min: number;
  max: number;
  onWidthChange: (width: number) => void;
  className?: string;
}

/**
 * Resizable pane boundary. WCAG 2.2 AA 2.5.7 (Dragging Movements) needs a
 * single-pointer alternative to the drag: the separator itself is focusable
 * and arrow keys resize it (Home/End snap to the clamps) — the story's
 * keyboard rule and this control's pointer rule are two paths to the same
 * clamped width.
 */
export function Splitter({
  label,
  side,
  width,
  min,
  max,
  onWidthChange,
  className,
}: SplitterProps) {
  const [dragging, setDragging] = useState(false);

  // Drag listeners subscribe SYNCHRONOUSLY in pointerdown — not in an effect:
  // pointer events can fire before React commits an effect's subscription
  // (the e2e drag test missed every move that way). Pointer capture on the
  // separator keeps events flowing while the pane re-renders mid-drag.
  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    const start = {
      startX: event.clientX,
      startWidth: width,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== start.pointerId) return;
      const delta =
        side === 'left'
          ? moveEvent.clientX - start.startX
          : start.startX - moveEvent.clientX;
      onWidthChange(start.startWidth + delta);
    };
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== start.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setDragging(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    let next: number | null = null;
    if (event.key === 'ArrowLeft') {
      next = side === 'left' ? width - KEYBOARD_STEP : width + KEYBOARD_STEP;
    } else if (event.key === 'ArrowRight') {
      next = side === 'left' ? width + KEYBOARD_STEP : width - KEYBOARD_STEP;
    } else if (event.key === 'Home') {
      next = min;
    } else if (event.key === 'End') {
      next = max;
    }
    if (next === null) return;
    event.preventDefault();
    onWidthChange(next);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={cn(
        // z-10 keeps the separator (and its fatter hit area) above the
        // positioned plot/inspector siblings — without it, paint order puts
        // the plot on top of the right half of the hit area and clicks on the
        // visible line land on the plot instead.
        'relative z-10 w-px shrink-0 cursor-col-resize touch-pan-y bg-border transition-colors',
        'hover:bg-primary/60',
        dragging && 'bg-primary',
        className,
      )}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      {/* Invisible fatter hit area around the 1px line (target size). */}
      <div className="absolute inset-y-0 -inset-x-2" aria-hidden="true" />
    </div>
  );
}
