import { useEffect, useRef, useState } from '@ledger/view';

/**
 * A figure that keeps up with a moving value: it closes most of the distance every tenth of a second, so
 * while the playhead runs through the years the figures run with it instead of trailing behind.
 */
export function Roll({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const state = useRef({ shown: value, target: value, frame: 0 });
  useEffect(() => {
    const st = state.current;
    st.target = value;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      st.shown = value;
      setShown(value);
      return;
    }
    if (st.frame) return;
    let last = performance.now();
    const tick = (now: number) => {
      const gap = st.target - st.shown;
      if (Math.abs(gap) <= Math.max(0.5, Math.abs(st.target) * 5e-4)) {
        st.shown = st.target;
        st.frame = 0;
      } else {
        st.shown += gap * (1 - Math.exp(-Math.min(48, now - last) / 90));
        st.frame = requestAnimationFrame(tick);
      }
      last = now;
      setShown(st.shown);
    };
    st.frame = requestAnimationFrame(tick);
  }, [value]);
  useEffect(() => () => {
    cancelAnimationFrame(state.current.frame);
    state.current.frame = 0;
  }, []);
  return <span className="num" aria-label={format(value)}>{format(shown)}</span>;
}
