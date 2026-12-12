import { useEffect, useState } from 'react';
import { Check, RotateCcw, ScanFace, TriangleAlert } from 'lucide-react';
import type { ForgeImageSelection } from '../adapterTypes';
import type { DirectorSession } from '../forge/directorSession';
import type { SvgOperation } from '../forge/imageQueue';
import type { SvgReview } from '../forge/svgReview';
import { rejectedBeforeJob, svgReason, type SvgTraits } from '../forge/svgPlan';
import type { ForgeCopy } from '../forge/forgeI18n';
import type { Bytes } from '../forge/workspaceStore';

function time(ms: number) {
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function SvgSummary({ review: r, copy: c }: { review: SvgReview; copy: ForgeCopy }) {
  const rows = [
    [c.gap, r.gaps],
    [c.unmeasured, r.unmeasured],
    [c.missing, r.missing],
    [c.misaligned, r.misaligned],
    [c.mask, r.masks],
    [c.semantics, r.semantics],
    [c.structure, r.structure],
  ] as const;
  return (
    <div className="svg-summary">
      <div className="plan-options">
        <span>
          {r.layers} {c.layerCount}
        </span>
        <span>
          {c.joints} {r.passed}
        </span>
        <span>
          {c.mask} {6 - r.masks.length}/6
        </span>
        <span>
          {c.elapsed} {time(r.elapsedMs)}
        </span>
      </div>
      <p>
        {c[r.expressions]} · {r.opacityHits}/3
      </p>
      {rows.map(
        ([label, items]) =>
          items.length > 0 && (
            <p className="svg-issue" key={label}>
              <strong>{label}</strong> · {[...new Set(items)].slice(0, 6).join(', ')}
            </p>
          ),
      )}
      {r.leaks > 0 && (
        <p className="svg-issue">
          {c.leaks} · {r.leaks}
        </p>
      )}
    </div>
  );
}

function Preview({ bytes, label }: { bytes: Bytes; label: string }) {
  const [url, setUrl] = useState('');
  const [large, expand] = useState(false);
  useEffect(() => {
    const src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [bytes]);
  return url ? (
    <button
      type="button"
      aria-label={label}
      className="chat-picture"
      aria-expanded={large}
      onClick={() => expand(!large)}
    >
      <img src={url} alt={label} />
    </button>
  ) : null;
}

export function Outfit({
  value,
  onChange,
  copy: c,
  disabled,
}: {
  value: SvgTraits;
  onChange: (value: SvgTraits) => void;
  copy: ForgeCopy;
  disabled: boolean;
}) {
  return (
    <details className="svg-traits">
      <summary>
        <ScanFace size={14} />
        {c.traits}
      </summary>
      <div className="creation-row">
        <select
          aria-label={c.neck}
          disabled={disabled}
          value={value.cover ?? ''}
          onChange={(event) => {
            const next = { ...value };
            if (event.target.value) next.cover = event.target.value as SvgTraits['cover'];
            else delete next.cover;
            onChange(next);
          }}
        >
          <option value="">{c.neck}</option>
          <option value="visible">{c.visibleNeck}</option>
          <option value="high-collar">{c.highCollar}</option>
          <option value="scarf">{c.scarf}</option>
        </select>
        <select
          aria-label={c.bottom}
          disabled={disabled}
          value={value.bottom ?? ''}
          onChange={(event) => {
            const next = { ...value };
            if (event.target.value) next.bottom = event.target.value as SvgTraits['bottom'];
            else delete next.bottom;
            onChange(next);
          }}
        >
          <option value="">{c.bottom}</option>
          <option value="pants">{c.pants}</option>
          <option value="skirt">{c.skirt}</option>
        </select>
      </div>
    </details>
  );
}

function JobStatus({ op, copy: c }: { op: SvgOperation; copy: ForgeCopy }) {
  const [now, set] = useState(Date.now);
  const step = op.steps[0];
  useEffect(() => {
    const timer = window.setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="svg-job" role="status">
      <strong>{step.path ? c.checking : c.drawing}</strong>
      <progress />
      <div>
        {time(Math.max(0, now - op.startedAt))} · {step.submission?.selection.modelSummary}
      </div>
      {step.jobId && (
        <small>
          {c.job} · {step.jobId}
        </small>
      )}
    </div>
  );
}

export function SvgProgress({
  op,
  copy: c,
  session: s,
  artist,
  editDraft,
  disabled,
}: {
  op: SvgOperation;
  copy: ForgeCopy;
  session: DirectorSession;
  artist: ForgeImageSelection | null | undefined;
  editDraft: () => void;
  disabled: boolean;
}) {
  const item = s.svgPending;
  const step = op.steps[0];
  const f = op.failure;
  const needsSubmit =
    step.mode === 'generate' &&
    (f?.retry === 'submit' || !!step.error || !step.submission || (!step.jobId && rejectedBeforeJob(f)));
  const reason = svgReason(f?.reasonCode ?? '');
  const detail =
    f?.actionHint === 'configure_svg_author'
      ? c.svgAuthor
      : reason === 'ai-media-option-unsupported'
        ? c.svgOptions
        : reason === 'svg-slot-changed'
          ? c.artistChanged
          : reason === 'svg-unsupported'
            ? c.vectorMissing
            : f?.actionHint === 'confirm_outcome_and_charges_before_new_request' ||
                reason === 'ai-provider-timeout' ||
                reason === 'ai-stream-broken'
              ? c.timeout
              : reason === 'ai-provider-unavailable'
                ? c.unreachable
                : reason === 'svg-no-rig'
                  ? c.badVector
                  : f?.message;
  if (s.busy) return <JobStatus op={op} copy={c} />;
  if (item && !op.stopped) {
    return (
      <article className="creation-plan svg-review">
        <header>
          <TriangleAlert size={16} />
          <strong>{c.requestReview}</strong>
        </header>
        <Preview bytes={item.preview} label={c.shots} />
        <SvgSummary review={item.review} copy={c} />
        <small>{c.keepStage}</small>
        <button className="create-primary" disabled={disabled} onClick={() => void s.applySvg()}>
          <Check size={14} />
          {c.applySvg}
        </button>
        <button disabled={disabled} onClick={() => void s.discard()}>
          {c.discardSvg}
        </button>
      </article>
    );
  }
  return (
    <article className="creation-plan svg-problem">
      {op.stopped && (
        <p>
          {c.stoppedHint} {step.stopOutcome ?? ''}
        </p>
      )}
      {detail && <p role="alert">{detail}</p>}
      {step.jobId && (
        <small>
          {c.job} · {step.jobId}
        </small>
      )}
      {step.mode === 'generate' && op.instruction && <p>{op.instruction}</p>}
      {!op.review && (
        <button
          className="create-primary"
          disabled={disabled || (needsSubmit && !artist?.supportsSvg)}
          onClick={() => void s.resume(artist?.revision)}
        >
          <RotateCcw size={14} />
          {needsSubmit ? c.trySvg : c.checkAgain}
        </button>
      )}
      {needsSubmit && <small>{c.svgCost}</small>}
      <div className="creation-row">
        {step.mode === 'generate' && (
          <button disabled={disabled} onClick={editDraft}>
            {c.draftAgain}
          </button>
        )}
        <button disabled={disabled} onClick={() => void s.discard()}>
          {c.discardSvg}
        </button>
      </div>
    </article>
  );
}
