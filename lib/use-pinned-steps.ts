'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';

// One gesture, one step, for a pinned stage (Nov 9 2026, 002 · EXPERIENCE).
//
// The section stays N screens tall and its stage stays sticky; what changes
// is who moves the scroll while the stage is pinned. A trackpad swipe, a
// wheel burst, an arrow / Page / Space key or a phone swipe moves exactly one
// step: the step commits at once and the page glides to that step's anchor
// (anchors split the pinned range evenly, the last one sits where the stage
// unpins, so there is no dead scroll after the last step). The momentum tail
// of a swipe is held, so it cannot carry into a second step; a fresh swipe
// inside the tail (a rising delta) counts as a new gesture.
// At the two ends the gesture is handed back to the browser, so scrolling up
// from the first step or down from the last leaves the section as usual.
// A gesture that enters the section from outside is held and settled on the
// nearest anchor instead of stepping. Native scrolling (scrollbar, a phone
// fling that started outside) still picks the step by position with
// hysteresis, then settles on the nearest anchor when it stops.
// prefers-reduced-motion: the glide is an instant jump.

const GAP_MS = 160;      // a pause this long ends a wheel gesture if the next delta jumps
const WHEEL_MIN = 24;    // px a wheel gesture travels before it counts
const SWIPE_MIN = 36;    // px a touch swipe travels (same as the Projects fan)
const RISE = 2.5;        // a delta this many times the tail's floor is a new swipe
const RISE_AFTER = 250;  // ms after a step before a rising delta may step again
const GLIDE_MS = 560;
const QUIET_MS = 600;    // a pause this long always ends a gesture
const SETTLE_MS = 180;   // fallback for browsers without scrollend

export function usePinnedSteps(
  sectionRef: RefObject<HTMLElement | null>,
  count: number,
  active: number,
  setActive: (i: number) => void,
  hysteresis: number,
) {
  const live = useRef(active);
  useEffect(() => { live.current = active; }, [active]);
  const goToRef = useRef<(i: number) => void>(() => {});

  useEffect(() => {
    const commit = (i: number) => { live.current = i; setActive(i); };
    const geo = () => {
      const s = sectionRef.current;
      if (!s) return null;
      const top = s.getBoundingClientRect().top + window.scrollY;
      const range = s.offsetHeight - window.innerHeight;
      if (range <= 0) return null;
      return { top, range, y: window.scrollY - top, gap: range / (count - 1) };
    };
    type Geo = NonNullable<ReturnType<typeof geo>>;
    const inside = (g: Geo) => g.y >= -1 && g.y <= g.range + 1;
    const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // The glide. html has scroll-behavior smooth, so every write is 'instant'.
    let raf = 0, driving = false, enterAt = -1;
    const glideTo = (target: number) => {
      cancelAnimationFrame(raf);
      const from = window.scrollY, d = target - from;
      if (reduce() || Math.abs(d) < 1) {
        driving = false;
        window.scrollTo({ top: target, behavior: 'instant' });
        return;
      }
      driving = true;
      const t0 = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, (now - t0) / GLIDE_MS);
        const e = 1 - Math.pow(1 - t, 3);
        window.scrollTo({ top: from + d * e, behavior: 'instant' });
        if (t < 1) raf = requestAnimationFrame(tick);
        else driving = false;
      };
      raf = requestAnimationFrame(tick);
    };
    const goTo = (i: number) => {
      const g = geo();
      if (!g) return;
      const k = Math.max(0, Math.min(count - 1, i));
      enterAt = -1;
      commit(k);
      glideTo(g.top + k * g.gap);
    };
    goToRef.current = goTo;
    // Returns false at an end, where the gesture belongs to the page.
    const step = (dir: number) => {
      const i = live.current + dir;
      if (i < 0 || i > count - 1) return false;
      goTo(i);
      return true;
    };
    // Snap a native scroll that stopped between anchors.
    let settleT: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      if (driving) return;
      const g = geo();
      if (!g || g.y <= 0.5 || g.y >= g.range - 0.5) return;
      const i = enterAt >= 0 ? enterAt : Math.round(g.y / g.gap);
      enterAt = -1;
      if (Math.abs(g.y - i * g.gap) > 1) goTo(i);
    };
    const settleSoon = (ms = SETTLE_MS) => { clearTimeout(settleT); settleT = setTimeout(settle, ms); };

    // Wheel and trackpad.
    let wLast = 0, wSum = 0, wActed = false, wReleased = false, wStepAt = 0, wFromInside = false;
    let wRecent: number[] = [], wDecays = 0, wFloor = Infinity;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // pinch zoom
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * window.innerHeight : e.deltaY;
      if (Math.abs(e.deltaX) > Math.abs(dy)) return;
      const g = geo();
      if (!g) return;
      const now = performance.now(), mag = Math.abs(dy);
      const n = wRecent.length;
      // Only a tail (at least three shrinking deltas since the step) can be
      // cut by a new swipe, when a delta climbs well over the tail's floor;
      // a swipe that is still speeding up is the same swipe.
      const rising = wActed && !wReleased && now - wStepAt > RISE_AFTER
        && wDecays >= 3 && mag > 20 && mag > wFloor * RISE;
      // A short pause only starts a new gesture if the delta jumps: a stream
      // that a janky frame stalled (the orb reveal fires as the section
      // arrives) keeps shrinking or repeats itself (5, 5, 5).
      const gap = now - wLast;
      const jumps = n === 0 || (mag > 20 && mag > wRecent[n - 1] * RISE);
      const paused = gap > QUIET_MS || (gap > GAP_MS && jumps);
      if (paused || rising) {
        wSum = 0; wActed = false; wReleased = false; wRecent = []; wDecays = 0; wFloor = Infinity;
        wFromInside = inside(g) || rising;
        if (wFromInside) enterAt = -1;
      }
      wLast = now;
      if (wActed) {
        if (n > 0 && mag <= wRecent[n - 1]) wDecays++;
        wFloor = Math.min(wFloor, mag);
      }
      wRecent.push(mag);
      if (wRecent.length > 4) wRecent.shift();
      if (wReleased || !inside(g)) return;
      e.preventDefault();
      // Arrived mid-gesture: hold, then settle on the end it came in from.
      if (!wFromInside) { wActed = true; enterAt = dy > 0 ? 0 : count - 1; settleSoon(GAP_MS + 40); return; }
      if (wActed) return; // the rest of this swipe, momentum included
      wSum += dy;
      if (Math.abs(wSum) < WHEEL_MIN) return;
      wActed = true; wStepAt = now;
      if (!step(wSum > 0 ? 1 : -1)) wReleased = true;
    };

    // Keys. Space on a focused control belongs to the control.
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      let dir = 0;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') dir = 1;
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') dir = -1;
      else if (e.key === ' ') {
        if (t?.closest('button, a, [role="link"], [role="button"]')) return;
        dir = e.shiftKey ? -1 : 1;
      }
      if (!dir) return;
      const g = geo();
      if (!g || !inside(g)) return;
      if (step(dir)) e.preventDefault();
    };

    // Touch. The first move decides: toward an end the page scrolls, otherwise
    // the section owns the touch and steps on release.
    let tY = 0, tOn = false, tDecided = false, tOwned = false;
    const onTouchStart = (e: TouchEvent) => {
      tOn = e.touches.length === 1;
      if (tOn) { tY = e.touches[0].clientY; tDecided = false; tOwned = false; }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!tOn) return;
      if (e.touches.length !== 1) { tOn = false; return; }
      const dy = tY - e.touches[0].clientY;
      if (!tDecided) {
        if (dy === 0) return;
        tDecided = true;
        const g = geo();
        const atEnd = dy < 0 ? live.current === 0 : live.current === count - 1;
        tOwned = !!g && inside(g) && !atEnd;
      }
      if (tOwned && e.cancelable) e.preventDefault();
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!tOn) return;
      tOn = false;
      if (!tOwned) return;
      const dy = tY - e.changedTouches[0].clientY;
      if (Math.abs(dy) < SWIPE_MIN || !step(dy > 0 ? 1 : -1)) settle();
    };

    // Native scroll: pick the step by position (stepped, with hysteresis),
    // then settle when it stops. Ignored while the glide drives the page.
    const hasScrollEnd = 'onscrollend' in window;
    const onScroll = () => {
      if (driving) return;
      const g = geo();
      if (!g) return;
      const raw = Math.min(1, Math.max(0, g.y / g.range)) * (count - 1);
      const prev = live.current, nearest = Math.round(raw);
      if (nearest !== prev && Math.abs(raw - prev) > 0.5 + hysteresis) commit(nearest);
      if (!hasScrollEnd) settleSoon();
    };
    const onScrollEnd = () => settle();

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    if (hasScrollEnd) window.addEventListener('scrollend', onScrollEnd);
    onScroll();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settleT);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('scroll', onScroll);
      if (hasScrollEnd) window.removeEventListener('scrollend', onScrollEnd);
    };
  }, [sectionRef, count, setActive, hysteresis]);

  return useCallback((i: number) => goToRef.current(i), []);
}
