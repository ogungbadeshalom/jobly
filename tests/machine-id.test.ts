import { describe, it, expect } from 'vitest';
import { getOrCreateMachineId, machineIdHash, MACHINE_ID_KEY } from '../src/main/machine-id';

/**
 * docs/DESIGN-auth-and-licensing.md §4.4 — machine-id.test.ts: stable across
 * reads; regenerates only when absent; the hash format.
 */

function memoryStore(seed: Record<string, string> = {}): {
  store: { get: (k: string) => string | null; set: (k: string, v: string) => void };
  data: Record<string, string>;
} {
  const data: Record<string, string> = { ...seed };
  return {
    data,
    store: {
      get: (k) => (k in data ? data[k] : null),
      set: (k, v) => {
        data[k] = v;
      }
    }
  };
}

describe('machine id', () => {
  it('is stable across reads', () => {
    const { store } = memoryStore();
    const a = getOrCreateMachineId(store, () => 'uuid-one');
    const b = getOrCreateMachineId(store, () => 'uuid-two');
    expect(a).toBe('uuid-one');
    expect(b).toBe('uuid-one');
  });

  it('regenerates only when absent (and persists the new id)', () => {
    const { store, data } = memoryStore();
    const id = getOrCreateMachineId(store, () => 'fresh-uuid');
    expect(id).toBe('fresh-uuid');
    expect(data[MACHINE_ID_KEY]).toBe('fresh-uuid');
    // A pre-existing id is never replaced.
    const seeded = memoryStore({ [MACHINE_ID_KEY]: 'kept' });
    expect(getOrCreateMachineId(seeded.store, () => 'never')).toBe('kept');
  });

  it('hashes to 64-char sha256 hex, stable for the same id', () => {
    const h1 = machineIdHash('some-machine-id');
    const h2 = machineIdHash('some-machine-id');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(machineIdHash('other-id')).not.toBe(h1);
  });
});
