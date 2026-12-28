import { useEffect, useRef, type RefObject } from 'react';

interface SmoothWheelOptions {
  /** Change this value (e.g. dialogId) to immediately cancel any in-flight scroll momentum */
  resetKey?: string | number;
  /** Optional callback fired synchronously when user starts a vertical wheel gesture */
  onWheelDirection?: (deltaY: number) => void;
}

function hasScrollableParent(target: EventTarget | null, boundary: HTMLElement, deltaY: number): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== boundary) {
    const style = window.getComputedStyle(node);
    const oy = style.overflowY;
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      const canScrollDown = deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1;
      const canScrollUp = deltaY < 0 && node.scrollTop > 1;
      if (canScrollDown || canScrollUp) return true;
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Adds frame-rate-independent inertial smooth mouse-wheel scrolling to a scrollable container.
 * Immediately yields to scrollbar dragging, keyboard scrolling, nested scrollables, and programmatic jumps.
 */
export function useSmoothWheelScroll(
  ref: RefObject<HTMLElement | null>,
  options?: SmoothWheelOptions
): void {
  const onWheelDirectionRef = useRef(options?.onWheelDirection);
  onWheelDirectionRef.current = options?.onWheelDirection;
  const resetKey = options?.resetKey;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let targetY = el.scrollTop;
    let currentY = el.scrollTop;
    let lastWrittenY = el.scrollTop;
    let lastScrollHeight = el.scrollHeight;
    let rafId = 0;
    let lastTime = 0;

    const stop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      targetY = el.scrollTop;
      currentY = el.scrollTop;
      lastWrittenY = el.scrollTop;
      lastScrollHeight = el.scrollHeight;
    };

    const step = (now: number) => {
      const externalDelta = el.scrollTop - lastWrittenY;
      if (Math.abs(externalDelta) > 2) {
        const heightDelta = el.scrollHeight - lastScrollHeight;
        // If older messages were prepended (scrollHeight grew and scrollTop shifted by ~same amount),
        // preserve smooth upward glide without snapping back
        if (Math.abs(heightDelta) > 2 && Math.abs(externalDelta - heightDelta) < 24) {
          currentY += externalDelta;
          targetY += externalDelta;
        } else {
          // Programmatic scroll jump (e.g. jump to bottom / scrollIntoView): yield immediately
          stop();
          return;
        }
      }

      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      targetY = Math.max(0, Math.min(maxScroll, targetY));

      const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 1 / 60;
      lastTime = now;

      const factor = 1 - Math.exp(-dt * 14);
      currentY += (targetY - currentY) * factor;

      if (Math.abs(targetY - currentY) < 0.4) {
        el.scrollTop = targetY;
        currentY = targetY;
        lastWrittenY = el.scrollTop;
        lastScrollHeight = el.scrollHeight;
        rafId = 0;
        return;
      }

      el.scrollTop = currentY;
      lastWrittenY = el.scrollTop;
      lastScrollHeight = el.scrollHeight;
      rafId = requestAnimationFrame(step);
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.shiftKey) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (hasScrollableParent(e.target, el, e.deltaY)) return;

      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll <= 0) return;

      e.preventDefault();

      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 34;
      else if (e.deltaMode === 2) dy *= el.clientHeight * 0.85;

      onWheelDirectionRef.current?.(dy);

      if (!rafId) {
        currentY = el.scrollTop;
        targetY = currentY;
        lastWrittenY = currentY;
        lastScrollHeight = el.scrollHeight;
        lastTime = performance.now();
      }

      targetY = Math.max(0, Math.min(maxScroll, targetY + dy));
      if (!rafId) {
        rafId = requestAnimationFrame(step);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', stop);
    el.addEventListener('keydown', stop);

    return () => {
      stop();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', stop);
      el.removeEventListener('keydown', stop);
    };
  }, [ref, resetKey]);
}
