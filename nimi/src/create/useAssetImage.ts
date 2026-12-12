import { useEffect, useState } from 'react';
import type { NimiStudioAdapter } from '../adapterTypes';
export function useAssetImage(adapter: NimiStudioAdapter, path: string) {
  const [image, setImage] = useState({ path: '', url: '', error: '' });
  useEffect(() => {
    if (!path) return;
    let closed = false;
    let url = '';
    void adapter
      .readAsset(path)
      .then((bytes) => {
        if (closed || adapter.signal.aborted) return;
        url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        setImage({ path, url, error: '' });
      })
      .catch((error) => {
        if (!closed && !adapter.signal.aborted) setImage({ path, url: '', error: String(error) });
      });
    return () => {
      closed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [adapter, path]);
  return image.path === path ? image : { path, url: '', error: '' };
}
