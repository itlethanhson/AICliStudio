import { useRef, useState } from 'react';

interface SplitResizerProps {
  onDrag: (deltaX: number) => void;
  onReset?: () => void;
  ariaLabel?: string;
  className?: string;
}

export function SplitResizer({
  onDrag,
  onReset,
  ariaLabel = 'Kéo để thay đổi độ rộng',
  className = '',
}: SplitResizerProps) {
  const [dragging, setDragging] = useState(false);
  const lastXRef = useRef(0);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      title="Kéo để chia lại độ rộng · Nháy đúp để đặt lại mặc định"
      className={`split-resizer ${dragging ? 'is-dragging' : ''} ${className}`.trim()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        lastXRef.current = e.clientX;
        setDragging(true);
        document.body.classList.add('is-resizing-col');
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const deltaX = e.clientX - lastXRef.current;
        if (deltaX !== 0) {
          lastXRef.current = e.clientX;
          onDrag(deltaX);
        }
      }}
      onPointerUp={(e) => {
        if (!dragging) return;
        setDragging(false);
        document.body.classList.remove('is-resizing-col');
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onPointerCancel={() => {
        if (!dragging) return;
        setDragging(false);
        document.body.classList.remove('is-resizing-col');
      }}
      onDoubleClick={() => onReset?.()}
    />
  );
}
