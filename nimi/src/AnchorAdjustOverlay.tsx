import { useRef, useState } from 'react';
import type { Anchors, Point } from './forge/types';
import type { ForgeCopy } from './forge/forgeI18n';
import type { NimiStudioAdapter } from './adapterTypes';
import { useAssetImage } from './create/useAssetImage';

const keys = ['eyeRCenter', 'eyeLCenter', 'mouthCenter', 'headPivot', 'neckPivot'] as const;
const clamp = (n: number, max: number) => Math.max(0, Math.min(max - 1, n));

export function AnchorAdjustOverlay({adapter, masterPath, anchors, copy, disabled, apply}: {
  adapter: NimiStudioAdapter; masterPath: string; anchors: Anchors; copy: ForgeCopy;
  disabled: boolean; apply: (points: Anchors) => void;
}) {
  const preview = useAssetImage(adapter, masterPath);
  const [points, setPoints] = useState<Anchors>(() => structuredClone(anchors));
  const [selected, setSelected] = useState<keyof Anchors>('mouthCenter');
  const stage = useRef<HTMLDivElement>(null);
  const buttons = useRef<Partial<Record<keyof Anchors, HTMLButtonElement | null>>>({});
  const move = (key: keyof Anchors, x: number, y: number) => {
    const point: Point = [clamp(x, 864), clamp(y, 1152)];
    setPoints(old => ({...old, [key]: point}));
  };
  function pointer(key: keyof Anchors, event: React.PointerEvent<HTMLButtonElement>) {
    if (!stage.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = stage.current.getBoundingClientRect();
    move(key, Math.round((event.clientX - rect.left) / rect.width * 864), Math.round((event.clientY - rect.top) / rect.height * 1152));
  }
  return <div className="forge-anchors">
    <p>{copy.anchorHelp}</p>
    {preview.error && <p role="alert">{preview.error}</p>}
    {preview.url && <div className="forge-anchor-stage" ref={stage}>
      <img src={preview.url} alt={copy.master_front} draggable={false} />
      {keys.map((key, index) => <button key={key} ref={node => { buttons.current[key] = node; }} type="button" aria-label={copy[key]} title={copy[key]} disabled={disabled}
        aria-pressed={selected === key} style={{left: points[key][0] / 864 * 100 + '%', top: points[key][1] / 1152 * 100 + '%'}}
        onPointerDown={event => { setSelected(key); event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => pointer(key, event)}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onFocus={() => setSelected(key)} onKeyDown={event => {
          const delta = ({ ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] } as Record<string, number[]>)[event.key];
          if (!delta) return;
          event.preventDefault();
          move(key, points[key][0] + delta[0], points[key][1] + delta[1]);
        }}>{index + 1}</button>)}
    </div>}
    <div className="forge-anchor-key">{keys.map((key, i) => <button type="button" key={key} disabled={disabled} aria-pressed={selected === key} onClick={() => buttons.current[key]?.focus()}>{i + 1} · {copy[key]}</button>)}</div>
    <button className="forge-secondary" type="button" disabled={disabled || !preview.url} onClick={() => apply(points)}>{copy.apply}</button>
  </div>;
}
