import { useEffect, useRef } from 'react';
import type { ViewTransform } from '../types';
import { useTheme } from '../theme/store';

export interface RulerProps {
  orientation: 'horizontal' | 'vertical';
  view: ViewTransform;
  length: number;
}

export function Ruler({ orientation, view, length }: RulerProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = orientation === 'horizontal' ? length : 18;
    const h = orientation === 'horizontal' ? 18 : length;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme['bg-ruler'];
    ctx.fillRect(0, 0, w, h);

    const minor = view.scale >= 8 ? 8 : view.scale >= 2 ? 16 : 64;
    const major = minor * 4;
    const offset = orientation === 'horizontal' ? view.offsetX : view.offsetY;
    const minWorld = Math.floor(-offset / view.scale / minor) * minor;
    const maxWorld = Math.ceil((length - offset) / view.scale / minor) * minor;

    ctx.font = '9px Consolas, monospace';
    ctx.textBaseline = 'top';
    for (let world = minWorld; world <= maxWorld; world += minor) {
      const pos = Math.round(world * view.scale + offset) + 0.5;
      if (pos < 0 || pos > length) continue;
      const isMajor = world % major === 0;
      ctx.strokeStyle = isMajor ? theme['ruler-tick-major'] : theme['ruler-tick'];
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (orientation === 'horizontal') {
        ctx.moveTo(pos, isMajor ? 8 : 12);
        ctx.lineTo(pos, 18);
      } else {
        ctx.moveTo(isMajor ? 8 : 12, pos);
        ctx.lineTo(18, pos);
      }
      ctx.stroke();
      if (isMajor) {
        ctx.fillStyle = theme['text-muted'];
        if (orientation === 'horizontal') ctx.fillText(String(world), pos + 2, 1);
        else {
          ctx.save();
          ctx.translate(10, pos + 2);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(String(world), 0, 0);
          ctx.restore();
        }
      }
    }
  }, [orientation, view, length, theme]);

  return (
    <canvas
      ref={ref}
      className={`ruler ${orientation}`}
      style={orientation === 'horizontal' ? { width: length, height: 18 } : { width: 18, height: length }}
    />
  );
}
