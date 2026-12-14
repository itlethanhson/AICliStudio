import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APPEARANCE,
  TERMINAL_PRESETS,
  buildTerminalTheme,
  isLightHexColor,
} from '../../client/src/terminal/terminalSettings.js';

const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

describe('terminalSettings theme & color contrast', () => {
  it('detects light vs dark hex colors accurately', () => {
    expect(isLightHexColor('#ffffff')).toBe(true);
    expect(isLightHexColor('#fff')).toBe(true);
    expect(isLightHexColor('#f6f8fa')).toBe(true);
    expect(isLightHexColor('#0a0e14')).toBe(false);
    expect(isLightHexColor('#000')).toBe(false);
    expect(isLightHexColor('invalid')).toBe(false);
  });

  it('builds complete 16-color ANSI palette and selectionBackground for dark theme', () => {
    const theme = buildTerminalTheme(DEFAULT_APPEARANCE);
    expect(theme.background).toBe(TERMINAL_PRESETS.githubDark.background);
    expect(theme.foreground).toBe(TERMINAL_PRESETS.githubDark.foreground);
    expect(theme.cursorAccent).toBe(TERMINAL_PRESETS.githubDark.background);
    expect(theme.selectionBackground).toBeTruthy();
    expect(theme.selectionInactiveBackground).toBeTruthy();
    for (const key of ANSI_KEYS) {
      expect(theme[key]).toBeTruthy();
    }
    expect(theme.white).not.toBe(theme.brightWhite);
  });

  it('builds readable dark-ink ANSI palette for light preset (#ffffff)', () => {
    const lightTheme = buildTerminalTheme({
      ...DEFAULT_APPEARANCE,
      background: TERMINAL_PRESETS.light.background,
      foreground: TERMINAL_PRESETS.light.foreground,
      cursor: TERMINAL_PRESETS.light.cursor,
    });
    const darkTheme = buildTerminalTheme(DEFAULT_APPEARANCE);

    for (const key of ANSI_KEYS) {
      expect(lightTheme[key]).toBeTruthy();
      expect(isLightHexColor(lightTheme[key] as string)).toBe(false);
    }
    expect(lightTheme.white).not.toBe(lightTheme.brightWhite);
    expect(lightTheme.yellow).not.toBe(darkTheme.yellow);
    expect(lightTheme.selectionBackground).toBeTruthy();
  });

  it('produces valid 16-color ANSI palettes and selectionBackground for all presets', () => {
    for (const [key, preset] of Object.entries(TERMINAL_PRESETS)) {
      const theme = buildTerminalTheme({
        ...DEFAULT_APPEARANCE,
        background: preset.background,
        foreground: preset.foreground,
        cursor: preset.cursor,
      });
      expect(theme.background, key).toBe(preset.background);
      expect(theme.foreground, key).toBe(preset.foreground);
      expect(theme.white, key).toBe(preset.foreground);
      expect(theme.selectionBackground, key).toBeTruthy();
      expect(theme.white, key).not.toBe(theme.brightWhite);
      for (const ansi of ANSI_KEYS) {
        expect(theme[ansi], `${key}.${ansi}`).toBeTruthy();
      }
    }
  });
});
