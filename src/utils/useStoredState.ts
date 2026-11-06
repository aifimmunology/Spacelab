import { useCallback, useState } from 'react';

// App-wide state kept in localStorage, so a preference set on one tissue applies
// to every tissue and survives reloads. Storage can be missing or throw (private
// windows, blocked site data); the state then just lives for the session.
export function useStoredState<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initialValue : (JSON.parse(raw) as T);
    } catch {
      return initialValue;
    }
  });

  const set = useCallback(
    (action: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const next = typeof action === 'function' ? (action as (p: T) => T)(prev) : action;
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // Not persisted; the in-memory value still applies.
        }
        return next;
      });
    },
    [key],
  );

  return [value, set] as const;
}
