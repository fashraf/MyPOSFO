import { useEffect, useState } from 'react';

/**
 * Whether the required terms panel is (or may soon be) on screen. Other first-visit panels — the welcome tour — wait
 * for it, so only one panel shows at a time and the required one comes first (device QA 2.3.3, issue 03: the tour
 * opened on top of "Please read and accept the terms").
 * Starts as "pending" until the terms check has answered.
 */
let pending = true;
const listeners = new Set<() => void>();

export function setTermsPending(next: boolean): void {
  if (next === pending) return;
  pending = next;
  listeners.forEach((listener) => listener());
}

export function termsPending(): boolean {
  return pending;
}

export function useTermsPending(): boolean {
  const [value, setValue] = useState(pending);
  useEffect(() => {
    const listener = () => setValue(pending);
    listeners.add(listener);
    setValue(pending);
    return () => { listeners.delete(listener); };
  }, []);
  return value;
}
