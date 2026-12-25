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

it('rewrites progress and cursor-up lines without losing genuine repeated events', () => {
  const id = { current: 1 };
  const initial = appendStructuredChunk([], 'same\r\nsame\r\n⠋ 10%\r', id);
  const updated = appendStructuredChunk(initial, '⠙ 50%\x1b[K\r\n\x1b[1A\r\x1b[2K✓ Done\r\n', id);
  expect(updated.flatMap(card => card.lines)).toEqual(['same', 'same', '✓ Done']);
  expect(updated.at(-1)?.kind).toBe('success');
  expect(initial.at(-1)?.lines).toContain('⠋ 10%');
});

it('handles split escape sequences, partial words and mixed tab output', () => {
  const id = { current: 1 };
  const first = appendStructuredChunk([], 'Tiế\x1b[3', id);
  const other = appendStructuredChunk([], 'separate', id);
  const second = appendStructuredChunk(first, '2mng Vi\x1b]0;hidden', id);
  const last = appendStructuredChunk(second, ' title\x07ệt 🙂\x1b[0m\r', id);
  expect(appendStructuredChunk(last, '\n', id)[0].lines).toEqual(['Tiếng Việt 🙂']);
  expect(other[0].lines).toEqual(['separate']);
});

it('keeps user boundaries and supports erasing and editing columns', () => {
  const id = { current: 1 };
  expect(stripAnsi('abc\x1b[3DZ')).toBe('Zbc');
  const prompt = appendUserPromptCard([], 'keep me', id);
  const cards = appendStructuredChunk(prompt, '\x1b[4AabcX\bD\x1b[2DZ\x1b[K\r\n', id);
  expect(cards.flatMap(card => card.lines)).toEqual(['keep me', 'abZ']);
});

it('keeps completed history across screen clears and caps cursor movement', () => {
  const id = { current: 1 };
  const lines = Array.from({ length: 90 }, (_, n) => 'event ' + n);
  const cards = appendStructuredChunk([], lines.join('\r\n') + '\r\n\x1b[2J\x1b[Hnew', id);
  expect(cards[0].lines[0]).toBe('event 0');
  expect(cards.at(-1)?.lines.at(-1)).toBe('new');
});

it('hides stale spinner text, supports CRLF split between batches and keeps real duplicates', () => {
  const id = { current: 1 };
  const first = appendStructuredChunk([], '⠋ Processing 90%\r', id);
  const second = appendStructuredChunk(first, '✓ Done\r', id);
  const cards = appendStructuredChunk(second, '\n✓ Done\r\n', id);
  expect(cards.flatMap(c => c.lines)).toEqual(['✓ Done', '✓ Done']);
});

it('handles an OSC link terminator across frames and edits a Unicode line', () => {
  const id = { current: 1 };
  const first = appendStructuredChunk([], '\x1b]8;;https://example.com\x1b', id);
  const cards = appendStructuredChunk(first, '\\X🙂Y\x1b[1D!\x1b]8;;\x1b\\', id);
  expect(cards[0].lines).toEqual(['X🙂!']);
});
