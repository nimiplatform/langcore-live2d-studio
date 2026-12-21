import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowUp,
  Camera,
  Check,
  Ellipsis,
  ImagePlus,
  Layers,
  Plus,
  Sparkles,
  Square,
  Scan as ScanNote,
  X,
} from 'lucide-react';
import { getNimiShell, requireNimiRuntime } from '@nimiplatform/app-shell';
import App, { type CreationStage } from '../../../src/App';
import { resolvePackCopy, findCharacterPack } from '../../../src/characters/registry';
import { useI18n } from '../../../src/i18n/translations';
import { buildDeclaredAiSlots } from '../declaredSlots';
import { NimiModelPillSlot } from '../NimiModelPillSlot';
import { forgeCopy, type ForgeCopy } from '../forge/forgeI18n';
import { decodeInputImageToPng } from '../forge/imageNormalize';
import { isSheetId } from '../forge/layerCatalog';
import type { DirectorSession } from '../forge/directorSession';
import type { Bytes, ChatMessage } from '../forge/workspaceStore';
import type { WorkspaceManager } from '../forge/workspaceManager';
import { useAssetImage } from './useAssetImage';
import { LayerMenu } from './LayerMenu';
import type { ForgeImageSelection } from '../adapterTypes';
import { svgNoteLimit, type SvgTraits } from '../forge/svgPlan';
import { Outfit, SvgProgress, SvgSummary } from './SvgControls';

function ModelStrip({
  copy,
  vector = false,
  canConfigureModels = true,
}: {
  copy: ForgeCopy;
  vector?: boolean;
  canConfigureModels?: boolean;
}) {
  if (!canConfigureModels) return null;
  return (
    <div className="creation-models">
      {!vector && (
        <div>
          <small>{copy.director}</small>
          <NimiModelPillSlot slot="rig_director" />
        </div>
      )}
      <div>
        <small>{copy.imageSlot}</small>
        <NimiModelPillSlot slot="rig_image" />
      </div>
    </div>
  );
}
export function Studio({
  manager,
  canConfigureModels = true,
}: {
  manager: WorkspaceManager | null;
  canConfigureModels?: boolean;
}) {
  const { locale } = useI18n();
  const copy = forgeCopy[locale];
  useEffect(() => {
    getNimiShell()?.setDeclaredSlots(buildDeclaredAiSlots(locale));
  }, [locale, manager]);
  // The upstream app exposes its stage callbacks only while Create is mounted.
  // Reopen that tab when a saved vector job is being observed after a reload.
  useEffect(() => {
    if (!manager?.recovered) return;
    const tabs = document.querySelectorAll<HTMLButtonElement>(
      'aside[data-tour="inspector"][data-tab] > div:first-child button',
    );
    Array.from(tabs)
      .find((b) => b.textContent?.trim() === copy.create)
      ?.click();
  }, [manager, copy]);
  return (
    <App
      hasLocalDevServices={false}
      createTab={{
        label: copy.create,
        blankLabel: copy.blank,
        sendLabel: copy.region,
        render: (stage) => (
          <CreateSidebar manager={manager} stage={stage} canConfigureModels={canConfigureModels} />
        ),
      }}
    />
  );
}

function CreateSidebar({
  manager,
  stage,
  canConfigureModels = true,
}: {
  manager: WorkspaceManager | null;
  stage: CreationStage;
  canConfigureModels?: boolean;
}) {
  const { locale } = useI18n();
  const c = forgeCopy[locale];
  const [session, setSession] = useState<DirectorSession>();
  const [error, setError] = useState('');
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!manager) return;
    manager.stage = stage.stageCharacter;
    let active = true;
    setMenu(false);
    setError('');
    if (manager.recovered) {
      const restored = manager.recovered;
      manager.recovered = undefined;
      setSession(restored);
      if (!restored.workspace.activeVersion) {
        manager.blank = restored;
        stage.enterBlankStage();
        return;
      }
      if (stage.characterId !== restored.id) {
        void stage
          .stageCharacter(
            restored.id as NonNullable<CreationStage['characterId']>,
            restored.data?.rig.version,
          )
          .catch((e) => setError(String(e)));
        return;
      }
    }
    if (!stage.characterId) setSession(manager.blank ?? manager.start(c.blank));
    else
      void manager
        .open(stage.characterId)
        .then((s) => {
          if (active) setSession(s);
        })
        .catch((err) => {
          if (active) setError(String(err));
        });
    return () => {
      active = false;
    };
  }, [manager, stage.characterId, stage.stageCharacter, c.blank]);
  function draft(s: DirectorSession) {
    manager!.blank = s;
    setSession(s);
    stage.enterBlankStage();
    setMenu(false);
  }
  if (
    !manager ||
    !session ||
    (stage.characterId &&
      stage.characterId !== session.id &&
      stage.characterId !== session.workspace.sourceId)
  )
    return (
      <section className="creation">
        <ModelStrip copy={c} canConfigureModels={canConfigureModels} />
        <div className="creation-welcome">
          <p>{error || (manager ? c.thinking : c.guest)}</p>
          {!manager && !error && (
            <button
              type="button"
              className="create-primary"
              style={{ marginTop: 10 }}
              onClick={() => void requireNimiRuntime({ feature: c.create, action: 'ai', slotId: 'rig_image' })}
            >
              {c.connectNimi}
            </button>
          )}
        </div>
      </section>
    );
  return (
    <Conversation
      key={stage.characterId ?? session.id}
      {...{ manager, stage, session, menu, setMenu, draft, canConfigureModels }}
    />
  );
}

function Attachment({ bytes, remove, title }: { bytes: Bytes; remove(): void; title: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const uri = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    setUrl(uri);
    return () => URL.revokeObjectURL(uri);
  }, [bytes]);
  return (
    <button title={title} aria-label={title} onClick={remove}>
      {url && <img alt="" src={url} />}
      <X size={12} />
    </button>
  );
}

function Picture({ session, path, label }: { session: DirectorSession; path: string; label: string }) {
  const { url } = useAssetImage(session.adapter, path);
  const [large, toggle] = useState(false);
  if (!url) return null;
  return (
    <button className="chat-picture" aria-label={label} aria-expanded={large} onClick={() => toggle(!large)}>
      <img src={url} alt={label} />
    </button>
  );
}

function Bubble({
  message: m,
  session: s,
  copy: c,
  artist,
}: {
  message: ChatMessage;
  session: DirectorSession;
  copy: ForgeCopy;
  artist: boolean;
}) {
  const w = s.workspace,
    valid = m.planRevision === w.awaiting && !s.data && !w.activeOperation && s.creationMode === 'png';
  const paths = m.images?.filter(
    (path) => !path.includes('/qa/') || (m.version && w.keptVersions.includes(m.version)),
  );
  if (m.notice === 'partial' && !w.activeOperation) return null;
  if (
    m.notice === 'reviewFailed' &&
    s.chat.some((item) => item.version === m.version && item.trace?.includes('observation'))
  )
    return null;
  if (!m.text && !m.notice && !m.plan && !paths?.length) return null;
  return (
    <article className={'chat-' + m.role + (m.svgReview && paths?.length ? ' chat-vector' : '')}>
      {m.notice && (
        <strong>
          {m.version && m.version === s.displayFailed ? c.savedVersion :
            m.svgReview ? (m.svgReview.decision === 'manual' ? c.manual : c.automatic) : c[m.notice]}{' '}
          {m.version ? '· v' + m.version : ''}
        </strong>
      )}
      {m.notice === 'reviewFailed' &&
        m.version &&
        w.keptVersions.includes(m.version) &&
        s.chat.some((item) => item.version === m.version && item.notice === 'published') && (
          <button className="create-review" disabled={s.busy} onClick={() => void s.review(m.version!)}>
            {c.reviewAgain}
          </button>
        )}
      {m.version && !m.notice && m.text && (
        <strong>
          {c.shots} · v{m.version}
        </strong>
      )}
      {m.text && <p>{m.notice === 'stopped' ? c.stoppedHint : m.text}</p>}
      {!!m.failed?.length && (
        <p>
          {c.failed} · {m.failed.map((id) => (isSheetId(id) ? c[id] : id)).join(', ')}
        </p>
      )}
      {!!paths?.length && (
        <div className="chat-images">
          {paths.map((path) => (
            <Picture
              key={path}
              session={s}
              path={path}
              label={m.version ? c.shots + ' v' + m.version : c.photo}
            />
          ))}
        </div>
      )}
      {m.svgReview && m.version && w.keptVersions.includes(m.version) && (
        <>
          <SvgSummary review={m.svgReview} copy={c} />
          {m.version === w.activeVersion && (
            <>
              {!!m.previousVersion && w.keptVersions.includes(m.previousVersion) && (
                <button
                  className="forge-secondary"
                  disabled={s.busy || !!w.activeOperation}
                  onClick={() => void s.rollback(m.previousVersion!)}
                >
                  {c.undo} v{m.previousVersion}
                </button>
              )}
              <p>{c.followUp}</p>
            </>
          )}
        </>
      )}
      {m.plan && (
        <section className="creation-plan">
          <header>
            <Layers size={15} />
            <strong>{c.plan}</strong>
            <span>{c[m.plan.framing]}</span>
          </header>
          <p>{m.plan.characterSummary}</p>
          <p>{m.plan.outfitSummary}</p>
          <div className="plan-options">
            {m.plan.optionalLayers.map((l) => (
              <span key={l.id} title={l.visualDescription}>
                {c[l.id]}
              </span>
            ))}
          </div>
          {!s.data && (
            <small>
              {9 + m.plan.optionalLayers.length} {c.cost}
            </small>
          )}
          {valid ? (
            <button
              disabled={s.busy || !artist}
              className="create-primary"
              onClick={() => void s.confirm(m.planRevision!)}
            >
              <Check size={15} />
              {c.start}
            </button>
          ) : (
            !s.data && <small>{c.expires}</small>
          )}
        </section>
      )}
    </article>
  );
}

type Draft = {
  text: string;
  images: Bytes[];
  traits?: SvgTraits;
  feedback?: NonNullable<CreationStage['feedback']>;
};
const drafts = new WeakMap<DirectorSession, Draft>();

function Conversation({
  manager,
  stage,
  session: s,
  menu,
  setMenu,
  draft,
  canConfigureModels,
}: {
  manager: WorkspaceManager;
  stage: CreationStage;
  session: DirectorSession;
  menu: boolean;
  setMenu(value: boolean): void;
  draft(s: DirectorSession): void;
  canConfigureModels: boolean;
}) {
  useSyncExternalStore(s.subscribe, s.snapshot);
  const { locale } = useI18n();
  const c = forgeCopy[locale],
    w = s.workspace;
  const [input, setInput] = useState<Draft>(() => drafts.get(s) ?? { text: '', images: [] });
  const [error, setError] = useState('');
  const [director, setDirector] = useState<boolean>();
  const [selection, setSelection] = useState<ForgeImageSelection | null>();
  const [confirmRevision, confirm] = useState<string>();
  const artist = selection?.supportsPng;
  const [suspended, setSuspended] = useState(s.adapter.signal.aborted);
  const [reading, setReading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const source = stage.characterId && findCharacterPack(stage.characterId);
  const feedback = stage.feedback;
  const op = w.activeOperation;
  const vector = s.creationMode === 'svg';
  const refining = vector && !!s.data?.svgSource;
  const confirming = confirmRevision !== undefined;
  const disabled = s.busy || suspended || reading;
  const blocked = disabled || !!op;
  useEffect(() => {
    drafts.set(s, input);
  }, [s, input]);
  useEffect(() => {
    let revision = 0;
    const probe = async () => {
      const check = ++revision;
      const [dir, img] = await Promise.all([
        s.adapter.getDirectorSelection().catch(() => null),
        s.adapter.getImageSelection().catch(() => null),
      ]);
      if (check === revision && !s.adapter.signal.aborted) {
        setDirector(!!dir?.available);
        setSelection(img);
      }
    };
    setSuspended(s.adapter.signal.aborted);
    const abort = () => setSuspended(true);
    s.adapter.signal.addEventListener('abort', abort);
    void probe();
    document.addEventListener('nimi:slot-change', probe);
    window.addEventListener('focus', probe);
    return () => {
      revision++;
      s.adapter.signal.removeEventListener('abort', abort);
      document.removeEventListener('nimi:slot-change', probe);
      window.removeEventListener('focus', probe);
    };
  }, [s]);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const reveal = () => {
      if (el.lastElementChild) el.scrollTop = el.scrollHeight;
    };
    el.addEventListener('load', reveal, true);
    return () => el.removeEventListener('load', reveal, true);
  }, [menu]);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [
    s.chat,
    s.streaming,
    s.phase,
    op?.steps.filter((step) => step.path || step.error).length,
    menu,
    vector,
  ]);
  useEffect(() => {
    if (
      !feedback ||
      feedback.characterId !== stage.characterId ||
      feedback.version !== stage.version ||
      (s.id !== feedback.characterId && w.sourceId !== feedback.characterId)
    )
      return;
    setMenu(false);
    setInput((old) => ({
      ...old,
      feedback,
      text: [old.text, ...feedback.notes.map((n) => n.note)].filter(Boolean).join('\n'),
    }));
    stage.clearFeedback();
    composer.current?.focus();
  }, [feedback, stage.characterId, stage.version, s]);
  useEffect(() => {
    s.locale = locale;
  }, [s, locale]);
  async function attach(files: Blob[]) {
    if (blocked || confirming || !files.length) return;
    setReading(true);
    setError('');
    try {
      const images: Bytes[] = [];
      for (const file of files) images.push((await decodeInputImageToPng(file)).bytes);
      setInput((old) => ({ ...old, images: [...old.images, ...images] }));
    } catch (err) {
      setError(String(err));
    } finally {
      setReading(false);
    }
  }
  async function submit(quick = false) {
    if (blocked) return;
    const f = input.feedback;
    if (f && (f.version !== stage.version || f.characterId !== stage.characterId)) {
      setError(c.failed);
      return;
    }
    const images = [...input.images];
    let annotation = '';
    const text = input.text.trim() || (s.data ? c.edit : c.blank);
    if (f) {
      images.push(new Uint8Array(await f.image.arrayBuffer()));
      annotation = JSON.stringify({ characterId: f.characterId, version: f.version, notes: f.notes });
    }
    if (vector) {
      if (!selection?.supportsSvg || !canSend) return;
      if (refining && !confirming) {
        confirm(selection.revision);
        return;
      }
      if (confirming && confirmRevision !== selection.revision) {
        confirm(undefined);
        setError(c.artistChanged);
        return;
      }
      confirm(undefined);
      setError('');
      const next = s.data && !refining ? manager.start(c.blank + ' ' + (manager.rows.length + 1)) : s;
      if (next !== s) {
        next.chooseMode('svg');
        next.locale = locale;
        drafts.set(next, input);
        draft(next);
      }
      await next.generateSvg(input.text.trim(), images, selection.revision, input.traits);
      if (!next.error) {
        drafts.delete(next);
        setInput({ text: '', images: [] });
      }
      return;
    }
    setInput({ text: '', images: [] });
    setError('');
    if (quick) await s.quick(images);
    else await s.send(text, images, annotation);
    if (s.error && (!s.chat.length || s.chat.at(-1)?.role === 'user')) {
      setInput((old) => (old.text || old.images.length ? old : input));
    }
  }
  const failure = error || s.error;
  const failureText = /confirm_outcome_and_charges_before_new_request|ai-stream-broken|ai-provider-timeout/i.test(failure)
    ? c.timeout
    : /ai-provider-unavailable/i.test(failure)
      ? c.unreachable
      : failure;
  const attachmentCount = input.images.length + Number(!!input.feedback);
  const canSend = vector
    ? !blocked &&
      !!selection?.supportsSvg &&
      input.text.length <= svgNoteLimit &&
      attachmentCount <= 1 &&
      (refining ? !!input.text.trim() || attachmentCount === 1 : attachmentCount === 1)
    : !!director &&
      !blocked &&
      (!!input.text.trim() || !!input.images.length) &&
      (!!s.data || !!input.images.length || !!w.references.length);
  return (
    <section
      className="creation"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void attach([...e.dataTransfer.files]);
      }}
    >
      <header className="creation-head">
        <strong title={w.name}>{source ? resolvePackCopy(source, locale).name : w.name}</strong>
        {!!w.activeVersion && <span>v{w.activeVersion}</span>}
        <button
          disabled={disabled}
          onClick={() => {
            const next = manager.start(c.blank + ' ' + (manager.rows.length + 1));
            next.chooseMode(s.creationMode);
            draft(next);
          }}
        >
          <Plus size={15} />
          {c.new}
        </button>
        <button
          title={c.tools}
          aria-label={c.tools}
          aria-expanded={menu}
          disabled={s.busy || suspended}
          onClick={() => setMenu(!menu)}
        >
          <Ellipsis size={17} />
        </button>
      </header>
      {!menu && (
        <div className="creation-modes">
          <div role="group" aria-label={c.modeTitle}>
            {(['svg', 'png'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={blocked}
                aria-pressed={s.creationMode === mode}
                onClick={() => {
                  confirm(undefined);
                  setError('');
                  s.chooseMode(mode);
                }}
              >
                {mode === 'svg' ? c.vector : c.paint}
              </button>
            ))}
          </div>
          <small>{vector ? c.vectorHint : c.paintHint}</small>
        </div>
      )}
      <ModelStrip copy={c} vector={vector} canConfigureModels={canConfigureModels} />
      {menu ? (
        <LayerMenu
          manager={manager}
          session={s}
          stage={stage}
          copy={c}
          close={() => setMenu(false)}
          draft={draft}
        />
      ) : (
        <>
          {!vector && director === false && <p className="create-hint">{c.unavailable}</p>}
          {!vector && selection !== undefined && !artist && <p className="create-hint">{c.artistMissing}</p>}
          {vector && selection !== undefined && !selection?.supportsSvg && (
            <p className="create-hint svg-warning">{selection?.supportsPng ? c.pngOnly : c.vectorMissing}</p>
          )}
          <div ref={list} className="chat-history studio-scroll" role="log" aria-live="polite">
            {!s.chat.length && !s.busy && (
              <div className="creation-welcome">
                <Sparkles size={23} />
                <strong>{vector && !refining ? c.newVector : s.data ? c.edit : c.intro}</strong>
                <p>
                  {vector
                    ? refining
                      ? c.reuse
                      : c.svgHelp
                    : director === false
                      ? c.fastHelp
                      : s.data
                        ? c.example
                        : c.starter}
                </p>
                {!vector && w.origin === 'copy' && !w.activeVersion && <p>{c.copy}</p>}
              </div>
            )}
            {s.chat.map((m, i) => (
              <Bubble key={i} message={m} session={s} copy={c} artist={!!artist} />
            ))}
            {s.streaming && <article className="chat-assistant">{s.streaming}</article>}
            {op?.mode === 'svg' && (
              <SvgProgress
                session={s}
                copy={c}
                disabled={disabled}
                op={op}
                artist={selection}
                editDraft={async () => {
                  try {
                    const bytes = await s.adapter.readAsset(op.images[0]);
                    await s.discard();
                    setInput({ text: op.instruction, images: [bytes], traits: op.traits });
                  } catch (e) {
                    setError(String(e));
                  }
                }}
              />
            )}
            {op && op.mode !== 'svg' && (
              <div className="creation-plan">
                <header>
                  <strong>{c.progress}</strong>
                  <span>
                    {op.steps.filter((t) => t.path).length} / {op.steps.length}
                  </span>
                </header>
                <progress max={op.steps.length} value={op.steps.filter((t) => t.path).length} />
                {op.steps.map((t) => (
                  <div key={t.targetId} title={t.error} className="creation-step">
                    {isSheetId(t.targetId) ? c[t.targetId] : t.targetId}
                    <span>{t.error ? c.failed : t.path ? '✓' : '·'}</span>
                  </div>
                ))}
                {!s.busy && (
                  <small className="layer-counts">
                    {c.savedCount} {op.steps.filter((t) => t.path).length} · {c.missingCount}{' '}
                    {op.steps.filter((t) => !t.path).length} · {c.nextCount}{' '}
                    {
                      op.steps.filter((t) => !t.path && t.mode === 'generate' && (!t.submission || t.error))
                        .length
                    }
                  </small>
                )}
                {!s.busy && (
                  <div className="creation-row">
                    <button className="create-primary" onClick={() => void s.resume()}>
                      {c.resume}
                    </button>
                    <button onClick={() => void s.discard()}>{c.discard}</button>
                  </div>
                )}
              </div>
            )}
            {s.busy && !s.streaming && op?.mode !== 'svg' && <small role="status">{c.thinking}</small>}
            {s.displayFailed && <div role="alert" className="creation-plan">
              <strong>{c.savedVersion} v{s.displayFailed}</strong>
              <button disabled={s.busy} onClick={()=>void s.redisplay()}>{c.redisplay}</button>
            </div>}
            {failureText && <p role="alert">{failureText}</p>}
          </div>
          <div className="creation-compose" inert={suspended}>
            {!op && !vector && director === false && (
              <button
                className="quick-build"
                disabled={blocked || !artist || (!input.images.length && (!w.references.length || !!s.data))}
                onClick={() => {
                  if (s.data) {
                    const next = manager.start(c.blank);
                    draft(next);
                    void next.quick(input.images);
                  } else void submit(true);
                }}
              >
                <Sparkles size={14} />
                {c.quick}
              </button>
            )}
            {vector && !op && (
              <>
                {refining && <small>{c.reuse}</small>}
                <Outfit
                  copy={c}
                  disabled={disabled || confirming}
                  value={input.traits ?? {}}
                  onChange={(traits) => setInput({ ...input, traits })}
                />
                {attachmentCount > 1 && <p role="alert">{c.oneImage}</p>}
              </>
            )}
            {op && s.busy && (
              <button className="forge-secondary svg-stop" onClick={() => s.stop()}>
                <Square size={13} />
                {c.cancel}
              </button>
            )}
            {!op && (
              <div className="creation-box">
                <div className="creation-thumbs">
                  {input.images.map((image, i) => (
                    <Attachment
                      key={i}
                      bytes={image}
                      title={c.remove}
                      remove={() =>
                        setInput({ ...input, images: input.images.filter((_, idx) => idx !== i) })
                      }
                    />
                  ))}
                  {input.feedback && (
                    <button aria-label={c.remove} onClick={() => setInput({ ...input, feedback: undefined })}>
                      <ScanNote />
                      {input.feedback.notes.length}
                      <X size={12} />
                    </button>
                  )}
                </div>
                <textarea
                  ref={composer}
                  rows={2}
                  maxLength={vector ? svgNoteLimit : 4000}
                  value={input.text}
                  placeholder={vector ? (refining ? c.svgEdit : c.svgPrompt) : s.data ? c.edit : c.prompt}
                  readOnly={confirming}
                  onChange={(e) => setInput({ ...input, text: e.target.value })}
                  onPaste={(e) => {
                    const files = [...e.clipboardData.files];
                    if (files.length) {
                      e.preventDefault();
                      void attach(files);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (canSend && !confirming) void submit();
                    }
                  }}
                />
                <div className="creation-row">
                  <label title={c.photo} className="creation-file">
                    <ImagePlus size={17} />
                    <input
                      type="file"
                      multiple={!vector}
                      accept="image/png,image/jpeg,image/webp"
                      aria-label={c.photo}
                      disabled={blocked || confirming || (vector && attachmentCount > 0)}
                      onChange={(e) => {
                        void attach([...(e.currentTarget.files ?? [])]);
                        e.currentTarget.value = '';
                      }}
                    />
                  </label>
                  <button
                    disabled={
                      !s.data || blocked || confirming || (vector && (!refining || attachmentCount > 0))
                    }
                    title={c.stage}
                    aria-label={c.stage}
                    onClick={() =>
                      void stage
                        .captureStagePng()
                        .then((blob) => (blob ? attach([blob]) : setError(c.failed)))
                        .catch((e) => setError(String(e)))
                    }
                  >
                    <Camera size={17} />
                  </button>
                  {vector && confirming && <button onClick={() => confirm(undefined)}>{c.backToEdit}</button>}
                  {s.busy ? (
                    <button className="create-primary" onClick={() => s.stop()}>
                      <Square size={13} />
                      {c.cancel}
                    </button>
                  ) : (
                    <button
                      className="create-primary"
                      aria-label={
                        vector ? (confirming ? c.svgConfirm : refining ? c.svgRefine : c.svgCreate) : c.send
                      }
                      title={vector ? c.svgCost : c.send}
                      disabled={!canSend}
                      onClick={() => void submit()}
                    >
                      {vector ? (
                        confirming ? (
                          c.svgConfirm
                        ) : refining ? (
                          c.svgRefine
                        ) : (
                          c.svgCreate
                        )
                      ) : (
                        <ArrowUp size={17} />
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
            {vector && !op && (
              <small className="svg-limit">
                {input.text.length} / {svgNoteLimit}
              </small>
            )}
            {(!vector || !op) && <small>{vector ? c.svgCost : c.shared}</small>}
          </div>
        </>
      )}
    </section>
  );
}
