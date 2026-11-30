import { createContext, useContext, useLayoutEffect, useState } from "react";

type Entry = { key: string; value: unknown };
export const PageMemory = createContext<Map<string, Entry> | null>(null);

// Keep one last committed value per slot, only for this authorized team workspace.
export function usePageValue<T>(slot: string, initial: T, key = "") {
  const memory = useContext(PageMemory);
  const previous = memory?.get(slot);
  const startingValue = previous?.key === key ? previous.value as T : initial;
  const [entry, setEntry] = useState(() => ({ memory, key, value: startingValue }));
  if (entry.key !== key || entry.memory !== memory) setEntry({ memory, key, value: startingValue });
  const value = entry.key === key && entry.memory === memory ? entry.value : startingValue;
  useLayoutEffect(() => {
    memory?.set(slot, { key, value });
  }, [memory, slot, key, value]);
  function update(next: T | ((current: T) => T)) {
    setEntry(current => ({
      memory, key,
      value: typeof next === "function" ? (next as (v: T) => T)(current.value) : next,
    }));
  }
  return [value, update] as const;
}

export function PageSkeleton({ label }: { label: string }) {
  return <div className="page-skeleton" role="status">
    <span className="visually-hidden">{label}</span>
    <div aria-hidden="true"><i /><i /><i /><i /></div>
  </div>;
}
