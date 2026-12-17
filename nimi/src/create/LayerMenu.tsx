import { useEffect, useState } from 'react';
import { LayerRetouch } from './LayerRetouch';
import { ReviewTools } from './ReviewTools';
import { ArrowUpLeft, Check, Download, FileUp, History, Layers, ScanFace, X } from 'lucide-react';
import type { CreationStage } from '../../../src/App';
import { AnchorAdjustOverlay } from '../AnchorAdjustOverlay';
import { exportCharacterZip, importCharacterZip } from '../characterArchive';
import { loadCharacter } from '../loadCharacter';
import type { WorkspaceManager } from '../forge/workspaceManager';
import type { DirectorSession } from '../forge/directorSession';
import type { ForgeCopy } from '../forge/forgeI18n';
import { hasSources } from '../forge/nonDestructiveMerge';
import { anchorsOf } from '../forge/rigEditor';
import { decodeInputImageToPng } from '../forge/imageNormalize';
import { OPTIONAL_LAYER_IDS, isOptionalLayerId } from '../forge/layerCatalog';
import { useAssetImage } from './useAssetImage';

export function LayerMenu({
  manager,
  session,
  stage,
  copy: c,
  close,
  draft,
}: {
  manager: WorkspaceManager;
  session: DirectorSession;
  stage: CreationStage;
  copy: ForgeCopy;
  close(): void;
  draft(s: DirectorSession): void;
}) {
  const { adapter, workspace: w, data } = session;
  const [rows, setRows] = useState(manager.rows);
  const [error, setError] = useState('');
  const [part, setPart] = useState(data?.rig.parts[0].id ?? '');
  const [extra, setExtra] = useState('opt_ahoge');
  const [dx, setX] = useState(0),
    [dy, setY] = useState(0);
  const [pivot, setPivot] = useState<[number, number]>();
  const selected = data?.rig.parts.find((p) => p.id === part);
  const preview = useAssetImage(adapter, data?.svgSource ? '' : data?.assets[part] ?? '');
  const [busy, setBusy] = useState(false);
  const report = (err: unknown) => setError(err instanceof Error ? err.message : String(err));
  useEffect(() => {
    void manager.store
      .list()
      .then((list) => {
        manager.rows = list;
        setRows(list);
      })
      .catch(report);
  }, [manager]);
  async function run(fn: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  }
  async function select(id: string) {
    const packId = await loadCharacter(adapter, id);
    await stage.stageCharacter(packId);
    close();
  }
  async function replace(file: File, id: string) {
    const { bytes } = await decodeInputImageToPng(file, 4096);
    close();
    await session.replace(isOptionalLayerId(id) ? 'sheet' : 'part', id, bytes);
  }
  const locked = busy || session.busy;
  return (
    <div className="creation-menu studio-scroll">
      <header>
        <strong>{c.tools}</strong>
        <button aria-label={c.close} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <ReviewTools provider={manager.reviewProvider} />
      <label className="creation-file">
        <FileUp />{session.locale.startsWith('zh')?'从 SVG 源稿新建':'New from SVG'}
        <input type="file" accept="image/svg+xml,.svg" aria-label="SVG" disabled={locked}
          onChange={e=>{
            const file=e.currentTarget.files?.[0];e.currentTarget.value='';
            if(file)void run(async()=>{
              if(!file.size||file.size>32*1024*1024)throw Error('Expected SVG up to 32 MiB.');
              const bytes=new Uint8Array(await file.arrayBuffer());
              const next=manager.start(file.name.replace(/\.svg$/i,'').slice(0,48)||'SVG');
              next.locale=session.locale;
              draft(next);
              await next.importArtwork(bytes);
            });
          }}/>
      </label>
      <fieldset disabled={locked}>
        <div className="creation-row">
          <label className="creation-file">
            <FileUp />
            {c.importZip}
            <input
              type="file"
              accept=".zip,application/zip"
              aria-label={c.importZip}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file)
                  void run(async () => {
                    const id = await importCharacterZip(adapter, file);
                    manager.rows = await manager.store.list();
                    await select(id);
                  });
              }}
            />
          </label>
          {data && (w.activeVersion || w.origin === 'legacy' || rows.some((r) => r.id === w.sourceId)) && (
            <button
              onClick={() =>
                void run(async () => {
                  const file = await exportCharacterZip(adapter, w.activeVersion ? w.id : w.sourceId!);
                  const a = document.createElement('a');
                  a.download = w.name.replace(/[\\/:*?"<>|]/g, '_') + '.zip';
                  a.href = URL.createObjectURL(file);
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                })
              }
            >
              <Download />
              {c.exportZip}
            </button>
          )}
        </div>
        {data?.pack.license.includes('NC-ND') && <p>{c.license}</p>}
        <details open={!data}>
          <summary>
            {c.projects} · {rows.length}
          </summary>
          {rows.map((row) => (
            <button
              key={row.id}
              className="creation-wide"
              onClick={() =>
                void run(async () => {
                  if (row.ready) await select(row.id);
                  else {
                    draft(await manager.open(row.id));
                    close();
                  }
                })
              }
            >
              <span>{row.name}</span>
              {row.id === w.id ? <Check /> : <ArrowUpLeft />}
            </button>
          ))}
        </details>
        {!!w.activeVersion && (
          <details open>
            <summary>
              <History />
              {c.versions}
            </summary>
            <div className="creation-row">
              {[...w.keptVersions].reverse().map((n) => (
                <button
                  key={n}
                  disabled={n === w.activeVersion || !!w.activeOperation}
                  aria-label={c.undo + ' v' + n}
                  onClick={() => {
                    close();
                    void session.rollback(n);
                  }}
                >
                  {n === w.activeVersion && <Check />}v{n}
                </button>
              ))}
            </div>
          </details>
        )}
        {data && (
          <details>
            <summary>
              <Layers />
              {c.layers}
            </summary>
            <select
              value={part}
              onChange={(e) => {
                setPart(e.target.value);
                setPivot(undefined);
              }}
              aria-label={c.pixel}
            >
              {data.rig.parts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameZh === p.id ? p.id : p.nameZh + ' · ' + p.id}
                </option>
              ))}
            </select>
            {data.svgSource && selected && data.assets[part] ? (
              <LayerRetouch key={part+'-'+w.activeVersion} copy={c} part={selected} session={session}
                version={w.activeVersion} path={data.assets[part]} disabled={locked||!!w.activeOperation}
                {...{close, report, pivot, setPivot}} />
            ) : <div className="layer-preview">
              {preview.url ? (
                <img alt={part} src={preview.url} />
              ) : (
                <img alt={part} src={session.host.sourceTexture?.(part)} />
              )}
            </div>}
            <div className="creation-row">
              <label className="creation-file">
                {c.replace}
                <input
                  type="file"
                  accept="image/png"
                  aria-label={c.replace}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    if (file) void run(() => replace(file, part));
                  }}
                />
              </label>
            </div>
            <div className="creation-row">
              <label>
                X <input type="number" value={dx} onChange={(e) => setX(Number(e.target.value))} />
              </label>
              <label>
                Y <input type="number" value={dy} onChange={(e) => setY(Number(e.target.value))} />
              </label>
              <button
                disabled={!dx && !dy}
                onClick={() => {
                  close();
                  void session.adjust({ action: 'move', partId: part, dx, dy });
                }}
              >
                {c.move}
              </button>
            </div>
            {data.svgSource && selected && (
              <div className="creation-row">
                {([0, 1] as const).map((axis) => (
                  <label key={axis}>
                    {axis ? 'Y' : 'X'}{' '}
                    <input
                      type="number"
                      step="0.1"
                      aria-label={c.pivot + ' ' + (axis ? 'Y' : 'X')}
                      value={(pivot ?? selected.pivot)[axis]}
                      onChange={(e) => {
                        const next: [number, number] = [...(pivot ?? selected.pivot)];
                        next[axis] = Number(e.target.value);
                        setPivot(next);
                      }}
                    />
                  </label>
                ))}
                <button
                  disabled={!pivot || !!w.activeOperation}
                  onClick={() => {
                    close();
                    void session.adjust({ action: 'pivot', partId: part, pivot: pivot! });
                  }}
                >
                  {c.pivot}
                </button>
              </div>
            )}
            <select aria-label={c.plannedExtras} value={extra} onChange={(e) => setExtra(e.target.value)}>
              {OPTIONAL_LAYER_IDS.map((id) => (
                <option key={id} value={id}>
                  {c[id]}
                </option>
              ))}
            </select>
            <label className="creation-file">
              {c.add}
              <input
                type="file"
                accept="image/png"
                aria-label={c.add}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  if (file) void run(() => replace(file, extra));
                }}
              />
            </label>
          </details>
        )}
        {data && (
          <details>
            <summary>
              <ScanFace />
              {c.adjust}
            </summary>
            {data.svgSource || hasSources(data) ? (
              <AnchorAdjustOverlay
                adapter={adapter}
                masterPath={data.svgSource ? data.avatar : data.raw.master_front!}
                anchors={anchorsOf(data.rig)}
                copy={data.svgSource ? { ...c, anchorHelp: c.anchorSvg, apply: c.editAnchors } : c}
                disabled={locked || !!w.activeOperation}
                apply={(anchors) => {
                  close();
                  void session.adjust({ action: data.svgSource ? 'anchors' : 'recut', anchors });
                }}
              />
            ) : (
              <p>{c.noRecut}</p>
            )}
          </details>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
