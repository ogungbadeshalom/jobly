/**
 * Off-DOM vision-click decoder — Actify delta 4 (#528).
 *
 * When the blocking UI is OUTSIDE the browser DOM (system sheets, OTP/captive
 * dialogs the page can't see), Actify falls back to a screenshot → vision-model
 * → normalized-[0,1000]-coordinate → OS-click loop behind an explicit capability
 * gate (docs/RESEARCH-actify-form-fill-method.md §2.4/§3.4). This module is the
 * pure core of that rung: the feature-flag gate, the prompt builder, the reply
 * decoder, and the [0,1000] → screen-pixel normalizer. OFF by default — never
 * enabled unless a caller opts in.
 */
import { describe, it, expect } from 'vitest';
import {
  OFF_DOM_CLICK_FLAG,
  offDomClickEnabled,
  buildVisionPrompt,
  parseVisionReply,
  normalizeToScreenCoord,
  type VisionStep,
} from '../src/main/off-dom-click';

describe('offDomClickEnabled — flag-gated, OFF by default', () => {
  it('is OFF when no flag is set', () => {
    expect(offDomClickEnabled({})).toBe(false);
    expect(offDomClickEnabled({ someOther: '1' })).toBe(false);
  });
  it('is ON only when the explicit flag is set truthy', () => {
    expect(offDomClickEnabled({ [OFF_DOM_CLICK_FLAG]: '1' })).toBe(true);
    expect(offDomClickEnabled({ [OFF_DOM_CLICK_FLAG]: 'true' })).toBe(true);
  });
  it('rejects a blank flag value as OFF', () => {
    expect(offDomClickEnabled({ [OFF_DOM_CLICK_FLAG]: '' })).toBe(false);
  });
});

describe('buildVisionPrompt', () => {
  it('embeds a data-uri screenshot and instructs normalized [0,1000] coordinates', () => {
    const p = buildVisionPrompt('data:image/png;base64,AAA', 'Dismiss the dialog');
    expect(p).toContain('data:image/png;base64,AAA');
    expect(p).toContain('[0,1000]');
    expect(p).toContain('JSON');
    expect(p).toContain('Dismiss the dialog');
  });
});

describe('parseVisionReply — decode + validate the model JSON', () => {
  it('decodes a confirm dialog with a click point', () => {
    const step: VisionStep | null = parseVisionReply(
      '{"dialog":"confirm","allow":[512,740],"code":null}'
    );
    expect(step).toEqual({ dialog: 'confirm', point: { x: 512, y: 740 }, code: null });
  });

  it('decodes an OTP code with no click point', () => {
    const step = parseVisionReply('{"dialog":"code","allow":null,"code":"482917"}');
    expect(step).toEqual({ dialog: 'code', point: null, code: '482917' });
  });

  it('returns null for a "none" dialog with no interaction needed', () => {
    const step = parseVisionReply('{"dialog":"none","allow":null,"code":null}');
    expect(step).toEqual({ dialog: 'none', point: null, code: null });
  });

  it('rejects coordinates outside [0,1000]', () => {
    const step = parseVisionReply('{"dialog":"confirm","allow":[1200,500],"code":null}');
    expect(step).toEqual({ dialog: 'confirm', point: null, code: null });
  });

  it('returns null for garbage / non-JSON', () => {
    expect(parseVisionReply('not json at all')).toBeNull();
    expect(parseVisionReply('{"dialog":"bogus"}')).toBeNull();
  });
});

describe('normalizeToScreenCoord — [0,1000] → real device pixels', () => {
  it('maps normalized coordinates to a 1920x1080 viewport', () => {
    expect(normalizeToScreenCoord({ x: 500, y: 500 }, 1920, 1080)).toEqual({
      x: 960,
      y: 540,
    });
  });
  it('clamps to the viewport bounds', () => {
    expect(normalizeToScreenCoord({ x: 1000, y: 1000 }, 800, 600)).toEqual({ x: 800, y: 600 });
    expect(normalizeToScreenCoord({ x: 0, y: 0 }, 800, 600)).toEqual({ x: 0, y: 0 });
  });
});