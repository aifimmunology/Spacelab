import { useEffect, useState } from 'react';

// One worker per open UMAP pane, created in the effect and terminated in its
// cleanup (never a module singleton: a terminate() would leave it dead for the
// next mount, e.g. under StrictMode). Null while the pane is closed.
export const useUmapWorker = (enabled: boolean) => {
  const [worker, setWorker] = useState<Worker | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const w = new Worker(new URL('../workers/umap.worker.ts', import.meta.url), {
      type: 'module',
    });
    setWorker(w);
    return () => {
      w.terminate();
      setWorker(null);
    };
  }, [enabled]);

  return worker;
};
