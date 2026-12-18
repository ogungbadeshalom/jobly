import { describe, it, expect } from 'vitest';
import { resolveLocateModel, LLM_MODEL } from '../src/main/config';

/**
 * Locate-model split (Midscene MIDSCENE_LOCATE_MODEL_* pattern): the model
 * used for locate/grounding calls is configurable via settings preference
 * `locateModel` or the JOBLY_LOCATE_MODEL env var, falling back GRACEFULLY to
 * the current single-model behavior (LLM_MODEL) when neither is set.
 */

describe('resolveLocateModel — graceful fallback to the current single model', () => {
  it('falls back to LLM_MODEL when nothing is configured', () => {
    expect(resolveLocateModel({}, {})).toBe(LLM_MODEL);
  });

  it('uses the JOBLY_LOCATE_MODEL env var when set', () => {
    expect(resolveLocateModel({}, { JOBLY_LOCATE_MODEL: 'glm-5.3-flash' })).toBe(
      'glm-5.3-flash'
    );
  });

  it('settings preference wins over the env var', () => {
    expect(
      resolveLocateModel({ locateModel: 'glm-5.3-air' }, { JOBLY_LOCATE_MODEL: 'glm-5.3-flash' })
    ).toBe('glm-5.3-air');
  });

  it('ignores blank/whitespace settings values (falls back)', () => {
    expect(resolveLocateModel({ locateModel: '   ' }, {})).toBe(LLM_MODEL);
    expect(resolveLocateModel({ locateModel: '' }, { JOBLY_LOCATE_MODEL: 'm' })).toBe('m');
  });

  it('trims the configured value', () => {
    expect(resolveLocateModel({ locateModel: '  glm-5.3-flash  ' }, {})).toBe('glm-5.3-flash');
  });
});
