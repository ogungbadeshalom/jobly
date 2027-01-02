import { describe, it, expect } from 'vitest';
import { mapField, type MappedField } from '../src/main/field-mapping';
import type { FormField, ProfileData } from '../src/main/field-mapping';

/**
 * Issue #558 §3 (PR-6) — EU LABEL MAP.
 * "EU forms: extend the label map (NL/DE/FR: Volledige naam, Telefoonnummer,
 * Telefonnummer, PLZ, Téléphone, Code postal...). Passwords/legal checkboxes
 * stay never-autofill."
 *
 * NL/DE/FR identity labels must map to the correct profile key, and a password
 * or legal-consent field must NEVER be autofilled — even when a learned answer
 * happens to exist for its label.
 */

const PROFILE: ProfileData = {
  name: 'Ada Lovelace',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  phone: '+31 6 12345678',
  location: 'Berlin, Germany'
};

function field(over: Partial<FormField> & { label: string }): FormField {
  return {
    id: over.id ?? 'f',
    label: over.label,
    type: over.type ?? 'text',
    nameAttr: over.nameAttr ?? '',
    required: over.required ?? false,
    ...over
  } as FormField;
}

const noLearned = (): string | null => null;

describe('PR-6 — EU (NL/DE/FR) label map', () => {
  it('NL phone (Telefoonnummer) maps to phone', () => {
    const m: MappedField = mapField(field({ label: 'Telefoonnummer' }), PROFILE, noLearned);
    expect(m.value).toBe(PROFILE.phone);
    expect(m.source).toBe('profile');
  });

  it('DE phone (Telefonnummer) maps to phone', () => {
    const m: MappedField = mapField(field({ label: 'Telefonnummer' }), PROFILE, noLearned);
    expect(m.value).toBe(PROFILE.phone);
  });

  it('FR phone (Téléphone) maps to phone', () => {
    const m: MappedField = mapField(field({ label: 'Téléphone' }), PROFILE, noLearned);
    expect(m.value).toBe(PROFILE.phone);
  });

  it('NL full name (Volledige naam) maps to name', () => {
    const m: MappedField = mapField(field({ label: 'Volledige naam' }), PROFILE, noLearned);
    expect(m.value).toBe('Ada Lovelace');
  });

  it('DE first name (Vorname) maps to firstName', () => {
    const m: MappedField = mapField(field({ label: 'Vorname' }), PROFILE, noLearned);
    expect(m.value).toBe('Ada');
  });

  it('DE last name (Nachname) maps to lastName', () => {
    const m: MappedField = mapField(field({ label: 'Nachname' }), PROFILE, noLearned);
    expect(m.value).toBe('Lovelace');
  });

  it('FR first name (Prénom) maps to firstName', () => {
    const m: MappedField = mapField(field({ label: 'Prénom' }), PROFILE, noLearned);
    expect(m.value).toBe('Ada');
  });

  it('DE postal (PLZ) maps to location', () => {
    const m: MappedField = mapField(field({ label: 'PLZ' }), PROFILE, noLearned);
    expect(m.value).toBe(PROFILE.location);
  });

  it('FR postal (Code postal) maps to location', () => {
    const m: MappedField = mapField(field({ label: 'Code postal' }), PROFILE, noLearned);
    expect(m.value).toBe(PROFILE.location);
  });
});

describe('PR-6 — passwords / legal checkboxes never autofill', () => {
  it('a password field is never filled even with a learned answer present', () => {
    const learned = (): string | null => 'secret123';
    const m: MappedField = mapField(
      field({ label: 'Password', nameAttr: 'password', id: 'pw' }),
      PROFILE,
      learned
    );
    expect(m.value).toBeNull();
  });

  it('a legal-consent checkbox is never autofilled', () => {
    const learned = (): string | null => 'true';
    const m: MappedField = mapField(
      field({ label: 'Privacy Policy consent', type: 'checkbox', nameAttr: 'consent' }),
      PROFILE,
      learned
    );
    expect(m.value).toBeNull();
  });

  it('DE password (Passwort) is never autofilled', () => {
    const learned = (): string | null => 'secret';
    const m: MappedField = mapField(
      field({ label: 'Passwort', nameAttr: 'password' }),
      PROFILE,
      learned
    );
    expect(m.value).toBeNull();
  });
});