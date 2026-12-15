import React, { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';

interface DraggableShowToolsButtonProps {
  onShow: () => void;
  label?: string;
}

const BUTTON_SIZE = 52;
const EDGE_GAP = 12;
const DRAG_THRESHOLD = 6;

function clampPosition(x: number, y: number) {
  return {
    x: Math.min(
      Math.max(EDGE_GAP, x),
      Math.max(EDGE_GAP, window.innerWidth - BUTTON_SIZE - EDGE_GAP)
    ),
    y: Math.min(
      Math.max(EDGE_GAP, y),
      Math.max(EDGE_GAP, window.innerHeight - BUTTON_SIZE - EDGE_GAP)
    ),
  };
}

/**
 * Fullscreen-only restore control. A plain tap shows the tools again;
 * dragging moves it without triggering that tap. Pointer Events cover
 * mouse, touch and pen with one code path.
 */
export const DraggableShowToolsButton: React.FC<
  DraggableShowToolsButtonProps
> = ({ onShow, label = 'Show Tools' }) => {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(
    null
  );
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  // Start bottom-centre, where the toolbar was, then keep the button
  // inside the viewport if the screen rotates or resizes.
  useEffect(() => {
    const place = () => {
      setPosition((prev) =>
        prev
          ? clampPosition(prev.x, prev.y)
          : clampPosition(
              window.innerWidth / 2 - BUTTON_SIZE / 2,
              window.innerHeight - BUTTON_SIZE - 20
            )
      );
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!position) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: position.x,
      originY: position.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    setPosition(clampPosition(drag.originX + dx, drag.originY + dy));
  };

  const endDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    suppressClickRef.current = drag.moved;
    dragRef.current = null;
  };

  const handleClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onShow();
  };

  if (!position) return null;

  return (
    <button
      type="button"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClick={handleClick}
      aria-label={label}
      aria-expanded={false}
      title={`${label} (drag to move)`}
      className="fixed z-40 flex cursor-grab touch-none items-center justify-center rounded-full border border-white/25 bg-slate-900/35 text-white shadow-lg shadow-black/20 backdrop-blur-md transition-colors select-none hover:bg-slate-900/55 active:cursor-grabbing"
      style={{
        left: position.x,
        top: position.y,
        width: BUTTON_SIZE,
        height: BUTTON_SIZE,
      }}
    >
      <Eye className="h-5 w-5" />
    </button>
  );
};
