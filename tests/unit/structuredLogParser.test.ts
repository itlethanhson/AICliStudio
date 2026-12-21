import { describe, expect, it } from 'vitest';
import {
  appendStructuredChunk,
  appendUserPromptCard,
  classifyStructuredLine,
  stripAnsi,
  type StructuredLogCard,
} from '../../client/src/utils/structuredLogParser.js';

describe('structuredLogParser', () => {
  it('strips ANSI CSI/OSC escape codes cleanly', () => {
    const raw = '\x1b[32m✓\x1b[0m \x1b]0;AICli\x07Built in 2.1s\r\n';
    expect(stripAnsi(raw)).toBe('✓ Built in 2.1s\n');
  });

  it('classifies commands, file changes, errors, and completions', () => {
    expect(classifyStructuredLine('npm run build --workspace=client')).toBe('command');
    expect(classifyStructuredLine('modified: src/App.tsx')).toBe('file');
    expect(classifyStructuredLine('Error: ENOENT no such file')).toBe('error');
    expect(classifyStructuredLine('✓ 34 tests passed')).toBe('success');
    expect(classifyStructuredLine('Thinking about architecture...')).toBe('info');
  });

  it('merges consecutive info lines and bounds maxCards', () => {
    const idRef = { current: 1 };
    let cards: StructuredLogCard[] = [];
    cards = appendStructuredChunk(cards, 'Line 1\nLine 2\n', idRef, 10);
    expect(cards).toHaveLength(1);
    expect(cards[0].kind).toBe('info');
    expect(cards[0].lines).toEqual(['Line 1', 'Line 2']);

    cards = appendStructuredChunk(cards, '\x1b[31mError: failed\x1b[0m\n', idRef, 10);
    expect(cards).toHaveLength(2);
    expect(cards[1].kind).toBe('error');
  });

  it('appends user prompt cards separately and filters spinner/box noise', () => {
    const idRef = { current: 1 };
    let cards: StructuredLogCard[] = [];
    cards = appendUserPromptCard(cards, 'Fix CSS button\nplease', idRef);
    expect(cards).toHaveLength(1);
    expect(cards[0].kind).toBe('user');
    expect(cards[0].lines).toEqual(['Fix CSS button', 'please']);

    // Spinner & box noise should be ignored; assistant output should not merge into user card
    cards = appendStructuredChunk(cards, '╭───╮\n⠋⠙⠹\nHere is the updated button style.\n', idRef);
    expect(cards).toHaveLength(2);
    expect(cards[1].kind).toBe('info');
    expect(cards[1].lines).toEqual(['Here is the updated button style.']);
  });
});
