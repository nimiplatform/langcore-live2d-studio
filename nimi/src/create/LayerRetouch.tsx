import { useEffect, useRef, useState } from 'react';
import { decodePng } from '../forge/browserRigKit';
import type { ForgeCopy } from '../forge/forgeI18n';
import { defaultRetouch, layerPoint, retouchLayer, type Retouch } from '../forge/layerRetouch';
import type { Point, Raster } from '../forge/types';
import type { DirectorSession } from '../forge/directorSession';
import type { Rig } from '../forge/workspaceStore';

type Props = {
  copy: ForgeCopy;
  session: DirectorSession;
  part: Rig['parts'][number];
  path: string;
  version: number;
  disabled: boolean;
  close(): void;
  report(error: unknown): void;
  pivot?: Point;
  setPivot(pivot: Point): void;
};

export function LayerRetouch({
  copy: c,
  session,
  part,
  path,
  version,
  disabled,
  close,
  report,
  pivot,
  setPivot,
}: Props) {
  const [source, load] = useState<Raster>();
  const [edit, set] = useState(() => defaultRetouch(part.id, version));
  const [changed, mark] = useState(false);
  const [pick, point] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const patch = (values: Partial<Retouch>) => set((prev) => ({ ...prev, ...values }));
  useEffect(() => {
    let live = true;
    void session.adapter
      .readAsset(path)
      .then(decodePng)
      .then((img) => {
        if (live) load(img);
      })
      .catch((err) => {
        if (live) report(err);
      });
    return () => {
      live = false;
    };
  }, [session, path]);
  useEffect(() => {
    if (!source || !canvas.current) return;
    const context = canvas.current.getContext('2d');
    if (!context) return;
    const { width, height, data } = retouchLayer(source, edit);
    context.putImageData(new ImageData(data, width, height), 0, 0);
    mark(data.some((v, i) => v !== source.data[i]));
  }, [source, edit]);

  const bounds = part.bounds;
  const [x, y] = pivot ?? part.pivot;
  const pin = pick ? [(x - bounds.x) / bounds.w, (y - bounds.y) / bounds.h] : edit.center;
  return (
    <fieldset className="retouch-layer" disabled={disabled || !source}>
      <div className="layer-preview">
        {source && (
          <div className="retouch-surface">
            <canvas
              aria-label={part.id}
              ref={canvas}
              width={source.width}
              height={source.height}
              onClick={(event) => {
                if (disabled) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const p: Point = [
                  (event.clientX - rect.left) / rect.width,
                  (event.clientY - rect.top) / rect.height,
                ];
                if (pick) setPivot(layerPoint(bounds, p));
                else patch({ center: p });
              }}
            />
            {pin.every((n) => n >= 0 && n <= 1) && (
              <i aria-hidden="true" style={{ left: pin[0] * 100 + '%', top: pin[1] * 100 + '%' }} />
            )}
          </div>
        )}
      </div>
      <div className="creation-row">
        <button aria-pressed={!pick} onClick={() => point(false)}>
          {c.warpAt}
        </button>
        <button disabled={changed} aria-pressed={pick} onClick={() => point(true)}>
          {c.pickPivot}
        </button>
      </div>
      {pick ? (
        <small>{c.pivotHint}</small>
      ) : (
        <>
          <div className="retouch-row">
            <label>
              {c.tint}{' '}
              <input
                type="color"
                value={edit.color}
                onChange={(e) => patch({ color: e.target.value, strength: edit.strength || 65 })}
              />
            </label>
            <input
              type="range"
              aria-label={c.strength}
              min={0}
              max={100}
              value={edit.strength}
              onChange={(e) => patch({ strength: Number(e.target.value) })}
            />
            <output>{edit.strength}%</output>
          </div>
          {(['dx', 'dy'] as const).map((key, i) => (
            <label className="retouch-row" key={key}>
              <span>
                {c.bend} {i ? 'Y' : 'X'}
              </span>
              <input
                aria-label={c.bend + ' ' + (i ? 'Y' : 'X')}
                type="range"
                min={-10}
                max={10}
                value={edit[key]}
                onChange={(e) => patch({ [key]: Number(e.target.value) })}
              />
              <output>{edit[key]}%</output>
            </label>
          ))}
          <small>{c.retouchHint}</small>
          <div className="creation-row">
            <button disabled={!changed} onClick={() => set(defaultRetouch(part.id, version))}>
              {c.undoPreview}
            </button>
            <button
              className="create-primary"
              disabled={!changed}
              onClick={() => {
                close();
                void session.adjust(edit);
              }}
            >
              {c.applyRetouch}
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}
