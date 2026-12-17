import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../../../src/i18n/translations';
import type { ReviewProvider } from '../forge/reviewProvider';

function Sharing({ service, zh }: { service: ReviewProvider; zh: boolean }) {
  const state = useSyncExternalStore(service.subscribe, service.snapshot);
  return (
    <>
      <button
        className="creation-wide"
        aria-pressed={state.running}
        onClick={() => (state.running ? void service.stop() : service.start(zh))}
      >
        {state.running
          ? zh
            ? '停止接收检查'
            : 'Stop accepting requests'
          : zh
            ? '接收其他应用的检查请求'
            : 'Accept checks from other apps'}
      </button>
      <p role="status">
        {state.error ||
          (state.busy
            ? zh
              ? '正在本机检查…'
              : 'Checking locally…'
            : state.connected
              ? zh
                ? '已开启，授权请到 Home → 集成。'
                : 'On. Manage access in Home → Integrations.'
              : state.running
                ? zh
                  ? '连接中…'
                  : 'Connecting…'
                : zh
                  ? '仅在开启时接收授权应用的角色 ZIP。在本机检查后清理临时副本，不编辑工程。'
                  : 'Inspect authorized ZIPs locally while open. Temporary copies are cleared after review. Projects stay unchanged.')}
      </p>
    </>
  );
}

export function ReviewTools({ provider }: { provider?: ReviewProvider }) {
  const zh = useI18n().locale.startsWith('zh');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ url: string; summary: string }>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  async function compare(files: File[]) {
    if (!files.length) return;
    setError('');
    setPreview(undefined);
    if (files.length > 2) {
      setError(zh ? '一次最多两份角色包' : 'Choose up to two packs.');
      return;
    }
    const run = new AbortController();
    pending.current = run;
    setBusy(true);
    try {
      const { reviewPoses } = await import('../forge/poseReview');
      const { png, result } = await reviewPoses(
        files.map((file, i) => ({ file, inputRef: String(i) })),
        run.signal,
        zh,
      );
      run.signal.throwIfAborted();
      setPreview({
        url: URL.createObjectURL(new Blob([png], { type: 'image/png' })),
        summary: result.summary,
      });
    } catch (e) {
      if (!run.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!run.signal.aborted) setBusy(false);
    }
  }
  return (
    <details className="pose-review">
      <summary>{zh ? '动作体检与比稿' : 'Check and compare poses'}</summary>
      <p>
        {zh
          ? '选择一至两份角色 ZIP，检查转头时的颈部，预览闭眼和张嘴。仅在本机处理，不入库。'
          : 'Pick one or two character ZIPs to check neck contact and preview expressions locally. No import.'}
      </p>
      <label className="creation-file">
        {busy ? (zh ? '检查中…' : 'Checking…') : zh ? '选择角色包检查' : 'Check ZIPs'}
        <input
          type="file"
          accept=".zip,application/zip"
          multiple
          disabled={busy}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = '';
            void compare(files);
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <>
          <p style={{ whiteSpace: 'pre-line' }}>{preview.summary}</p>
          <a href={preview.url} download="pose-review.png">
            <img src={preview.url} alt={preview.summary} />
            {zh ? '保存对比图' : 'Save comparison'}
          </a>
        </>
      )}
      {provider && <Sharing service={provider} zh={zh} />}
    </details>
  );
}
