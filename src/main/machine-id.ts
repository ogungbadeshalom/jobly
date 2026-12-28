/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1): a stable
 * PER-INSTALL machine identity — a random UUID generated at first run and
 * persisted, hashed (SHA-256) into the license payload's `machine` field.
 *
 * Deliberately NOT a hardware fingerprint: a reinstall (or a support reset)
 * regenerates the id, and the owner simply re-issues the license. The hash
 * (not the raw id) travels inside licenses, so a leaked license file does
 * not leak the id itself.
 */

import { createHash, randomUUID } from 'node:crypto';

/** The persistence seam — the settings store's preference pair in production. */
export interface MachineIdStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const MACHINE_ID_KEY = 'machineId';

/**
 * The per-install machine id: stable across reads; regenerated only when
 * absent. `random` is injected (tests) — production uses crypto.randomUUID.
 */
export function getOrCreateMachineId(store: MachineIdStore, random: () => string = randomUUID): string {
  const existing = store.get(MACHINE_ID_KEY);
  if (existing && existing.trim()) return existing.trim();
  const id = random();
  store.set(MACHINE_ID_KEY, id);
  return id;
}

/** sha256 hex of the machine id — the form that travels in license payloads. */
export function machineIdHash(machineId: string): string {
  return createHash('sha256').update(machineId, 'utf8').digest('hex');
}
