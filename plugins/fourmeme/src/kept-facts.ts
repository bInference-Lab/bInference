/** Facts the venue keeps for its decoder, at most a fixed number, the oldest dropped first. */
export interface KeptFacts<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
}

/** Keeps at most `size` facts; each new key past that drops the one kept longest. */
export function keptFacts<V>(size: number): KeptFacts<V> {
  const kept = new Map<string, V>();
  return {
    get: (key) => kept.get(key),
    set(key, value) {
      kept.delete(key);
      kept.set(key, value);
      for (const oldest of kept.keys()) {
        if (kept.size <= size) {
          break;
        }
        kept.delete(oldest);
      }
    },
  };
}
