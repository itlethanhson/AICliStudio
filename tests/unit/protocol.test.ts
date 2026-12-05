import { describe, expect, it } from 'vitest';
import { isValidResize, parseClientMsg } from '../../shared/src/protocol.js';

describe('Shared Protocol Validation', () => {
  it('validates resize bounds', () => {
    expect(isValidResize(100, 30)).toBe(true);
    expect(isValidResize(19, 30)).toBe(false);
    expect(isValidResize(501, 30)).toBe(false);
    expect(isValidResize(100, 4)).toBe(false);
    expect(isValidResize(100.5, 30)).toBe(false);
  });

  it('parses valid client control messages and rejects malformed ones', () => {
    expect(parseClientMsg('{"type":"resize","cols":120,"rows":40}')).toEqual({
      type: 'resize',
      cols: 120,
      rows: 40,
    });
    expect(parseClientMsg('{"type":"flow","action":"pause"}')).toEqual({
      type: 'flow',
      action: 'pause',
    });
    expect(parseClientMsg('{"type":"resize","cols":5,"rows":30}')).toBeNull();
    expect(parseClientMsg('{"type":"unknown"}')).toBeNull();
    expect(parseClientMsg('not-json')).toBeNull();
  });
});
