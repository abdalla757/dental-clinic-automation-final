import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { ClinicClient } from './supabase';

const interval = 3000;

export function useScopedRefresh(
  client: ClinicClient,
  scope: string | number | false,
  read: (signal: AbortSignal) => Promise<void>,
) {
  const readLatest = useEffectEvent(read);
  const inFlight = useRef<Promise<void> | undefined>(undefined);

  useLayoutEffect(() => {
    if (scope === false) return;
    let active = true;
    let timer: number | undefined;
    let running: AbortController | undefined;
    let nextRead = 0;
    function reconcile() {
      window.clearTimeout(timer);
      if (!active || document.visibilityState !== 'visible' || !navigator.onLine || running) return;
      if (inFlight.current) {
        // The previous scope was aborted. Wait for that read to settle.
        void inFlight.current.then(reconcile, reconcile);
        return;
      }
      const delay = nextRead - performance.now();
      if (delay > 0) {
        timer = window.setTimeout(reconcile, delay);
        return;
      }
      const controller = new AbortController();
      running = controller;
      nextRead = performance.now() + interval;
      const pending = readLatest(controller.signal);
      inFlight.current = pending;
      function settled() {
        if (inFlight.current === pending) inFlight.current = undefined;
        running = undefined;
        reconcile();
      }
      void pending.then(settled, settled);
    }
    function resume() {
      nextRead = 0;
      reconcile();
    }
    function disconnect() {
      running?.abort();
      window.clearTimeout(timer);
    }

    reconcile();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', disconnect);
    return () => {
      active = false;
      disconnect();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', disconnect);
    };
  }, [client, scope]);
}
