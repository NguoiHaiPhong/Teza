import { useLayoutEffect, useRef } from "react";
import { GripVertical } from "lucide-react";

type Point = { x: number; y: number };
let offset: Point = { x: 0, y: 0 };

export function useCallBarPosition(floating: boolean, label: string) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<(Point & { id: number }) | null>(null);
  const applied = useRef<Point>({ x: 0, y: 0 });

  function move(next: Point) {
    const el = panel.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const left = box.left - applied.current.x;
    const top = box.top - applied.current.y;
    const x = Math.max(8, Math.min(left + next.x, window.innerWidth - box.width - 8));
    const y = Math.max(8, Math.min(top + next.y, window.innerHeight - box.height - 8));
    offset = applied.current = { x: x - left, y: y - top };
    el.style.transform = `translate(${offset.x}px,${offset.y}px)`;
    const below = window.innerHeight - y - box.height;
    const above = below < 320 && y > below;
    el.style.setProperty("--devices-top", above ? "auto" : "calc(100% + 8px)");
    el.style.setProperty("--devices-bottom", above ? "calc(100% + 8px)" : "auto");
    el.style.setProperty("--devices-height", `${Math.max(0, (above ? y : below) - 16)}px`);
  }

  useLayoutEffect(() => {
    const el = panel.current;
    if (!floating || !el) return;
    const fit = () => move(offset);
    fit();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(el);
    window.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      el.style.removeProperty("transform");
      for (const key of ["top", "bottom", "height"]) {
        el.style.removeProperty(`--devices-${key}`);
      }
      applied.current = { x: 0, y: 0 };
      drag.current = null;
    };
  }, [floating]);

  const grip = floating && (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="hover-menu flex h-9 w-6 shrink-0 touch-none select-none items-center justify-center rounded-lg cursor-grab active:cursor-grabbing"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id: event.pointerId,
          x: event.clientX - offset.x,
          y: event.clientY - offset.y,
        };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        move({ x: event.clientX - start.x, y: event.clientY - start.y });
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={() => move({ x: 0, y: 0 })}
      onKeyDown={(event) => {
        const { x, y } = offset;
        switch (event.key) {
          case "Home":
            move({ x: 0, y: 0 });
            break;
          case "ArrowLeft":
            move({ x: x - 16, y });
            break;
          case "ArrowRight":
            move({ x: x + 16, y });
            break;
          case "ArrowUp":
            move({ x, y: y - 16 });
            break;
          case "ArrowDown":
            move({ x, y: y + 16 });
            break;
          default:
            return;
        }
        event.preventDefault();
      }}
    >
      <GripVertical className="h-5 w-5" />
    </button>
  );

  return { panel, grip };
}
