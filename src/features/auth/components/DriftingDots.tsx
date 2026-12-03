import { useEffect, useRef } from 'react';

/**
 * Small dots drifting slowly behind the sign-in panel, a few joined by faint dotted lines when they pass close:
 * enough movement to feel alive, too little to distract. Stops for reduced motion and when the tab is hidden.
 */
export function DriftingDots({ count = 34, className }: { count?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0;
    let h = 0;
    const resize = () => {
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const dots = Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 1 + Math.random() * 1.6,
      vx: (Math.random() - 0.5) * 0.12,
      vy: (Math.random() - 0.5) * 0.12,
      a: 0.12 + Math.random() * 0.22,
    }));

    let frame = 0;
    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.setLineDash([2, 4]);
      for (let i = 0; i < dots.length; i++) {
        for (let j = i + 1; j < dots.length; j++) {
          const dx = dots[i]!.x - dots[j]!.x;
          const dy = dots[i]!.y - dots[j]!.y;
          const d = Math.hypot(dx, dy);
          if (d < 90) {
            ctx.strokeStyle = `rgba(30,58,138,${0.08 * (1 - d / 90)})`;
            ctx.beginPath();
            ctx.moveTo(dots[i]!.x, dots[i]!.y);
            ctx.lineTo(dots[j]!.x, dots[j]!.y);
            ctx.stroke();
          }
        }
      }
      for (const d of dots) {
        ctx.fillStyle = `rgba(30,58,138,${d.a})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    const step = () => {
      for (const d of dots) {
        d.x += d.vx;
        d.y += d.vy;
        if (d.x < -5) d.x = w + 5; else if (d.x > w + 5) d.x = -5;
        if (d.y < -5) d.y = h + 5; else if (d.y > h + 5) d.y = -5;
      }
      draw();
      frame = requestAnimationFrame(step);
    };
    if (still) draw(); else frame = requestAnimationFrame(step);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
    };
  }, [count]);

  return <canvas ref={ref} aria-hidden className={className} />;
}
