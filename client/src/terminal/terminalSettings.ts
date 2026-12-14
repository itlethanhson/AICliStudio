import type { ITheme } from '@xterm/xterm';

export type TerminalCursorStyle = 'block' | 'underline' | 'bar';

export interface TerminalAppearance {
  fontFamily: string;
  fontSize: number;
  background: string;
  foreground: string;
  cursor: string;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
}

export const CURSOR_PRESETS: Array<{
  id: string;
  label: string;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
}> = [
  { id: 'block-blink', label: 'Khối · Nháy', cursorStyle: 'block', cursorBlink: true },
  { id: 'block-solid', label: 'Khối · Tĩnh', cursorStyle: 'block', cursorBlink: false },
  { id: 'bar-blink', label: 'Gạch dọc · Nháy', cursorStyle: 'bar', cursorBlink: true },
  { id: 'bar-solid', label: 'Gạch dọc · Tĩnh', cursorStyle: 'bar', cursorBlink: false },
  { id: 'underline-blink', label: 'Gạch dưới · Nháy', cursorStyle: 'underline', cursorBlink: true },
  { id: 'underline-solid', label: 'Gạch dưới · Tĩnh', cursorStyle: 'underline', cursorBlink: false },
];

export const TERMINAL_PRESETS: Record<string, { label: string; background: string; foreground: string; cursor: string }> = {
  githubDark: {
    label: 'GitHub Dark',
    background: '#0a0e14',
    foreground: '#e6edf3',
    cursor: '#3fb950',
  },
  emerald: {
    label: 'Emerald Matrix',
    background: '#08110d',
    foreground: '#d1fae5',
    cursor: '#10b981',
  },
  oneDark: {
    label: 'One Dark Pro',
    background: '#1e2127',
    foreground: '#abb2bf',
    cursor: '#528bff',
  },
  tokyoNight: {
    label: 'Tokyo Night',
    background: '#1a1b26',
    foreground: '#c0caf5',
    cursor: '#7aa2f7',
  },
  dracula: {
    label: 'Dracula',
    background: '#1e1f29',
    foreground: '#f8f8f2',
    cursor: '#ff79c6',
  },
  catppuccin: {
    label: 'Catppuccin Mocha',
    background: '#1e1e2e',
    foreground: '#cdd6f4',
    cursor: '#f5e0dc',
  },
  monokai: {
    label: 'Monokai Pro',
    background: '#272822',
    foreground: '#f8f8f2',
    cursor: '#a6e22e',
  },
  nord: {
    label: 'Nord',
    background: '#2e3440',
    foreground: '#d8dee9',
    cursor: '#88c0d0',
  },
  solarizedDark: {
    label: 'Solarized Dark',
    background: '#002b36',
    foreground: '#93a1a1',
    cursor: '#2aa198',
  },
  light: {
    label: 'Light Clean',
    background: '#ffffff',
    foreground: '#1f2328',
    cursor: '#0969da',
  },
};

export const FONT_OPTIONS = [
  "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
  "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
  "'JetBrains Mono', Consolas, monospace",
  "'Fira Code', Consolas, monospace",
  "'Source Code Pro', Consolas, monospace",
  "'IBM Plex Mono', Consolas, monospace",
  "'Hack', Consolas, monospace",
  "Consolas, 'Courier New', monospace",
  "'Lucida Console', 'Courier New', monospace",
];

const STORAGE_KEY = 'aiclistudio_terminal_appearance';

export const DEFAULT_APPEARANCE: TerminalAppearance = {
  fontFamily: FONT_OPTIONS[0],
  fontSize: 14,
  background: TERMINAL_PRESETS.githubDark.background,
  foreground: TERMINAL_PRESETS.githubDark.foreground,
  cursor: TERMINAL_PRESETS.githubDark.cursor,
  cursorStyle: 'block',
  cursorBlink: true,
};

const VALID_CURSOR_STYLES: TerminalCursorStyle[] = ['block', 'underline', 'bar'];

export function loadTerminalAppearance(): TerminalAppearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APPEARANCE };
    const parsed = JSON.parse(raw) as Partial<TerminalAppearance>;
    return {
      ...DEFAULT_APPEARANCE,
      ...parsed,
      fontSize: typeof parsed.fontSize === 'number' ? Math.min(24, Math.max(10, parsed.fontSize)) : 14,
      cursorStyle:
        parsed.cursorStyle && VALID_CURSOR_STYLES.includes(parsed.cursorStyle)
          ? parsed.cursorStyle
          : DEFAULT_APPEARANCE.cursorStyle,
      cursorBlink: typeof parsed.cursorBlink === 'boolean' ? parsed.cursorBlink : DEFAULT_APPEARANCE.cursorBlink,
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function saveTerminalAppearance(val: TerminalAppearance): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(val));
}

export function isLightHexColor(hex: string): boolean {
  const raw = hex.trim().replace(/^#/, '');
  let r: number;
  let g: number;
  let b: number;
  if (raw.length === 3 && /^[0-9a-fA-F]{3}$/.test(raw)) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
  } else if ((raw.length === 6 || raw.length === 8) && /^[0-9a-fA-F]{6,8}$/.test(raw)) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  } else {
    return false;
  }
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance >= 0.6;
}

const DARK_ANSI_PALETTE = {
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc',
} as const;

const LIGHT_ANSI_PALETTE = {
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#bf8700',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
} as const;

export function buildTerminalTheme(appearance: TerminalAppearance): ITheme {
  const isLight = isLightHexColor(appearance.background);
  const palette = isLight ? LIGHT_ANSI_PALETTE : DARK_ANSI_PALETTE;
  const brightWhite =
    palette.brightWhite.toLowerCase() === appearance.foreground.toLowerCase()
      ? isLight
        ? '#0a0c10'
        : '#ffffff'
      : palette.brightWhite;
  return {
    ...palette,
    background: appearance.background,
    foreground: appearance.foreground,
    white: appearance.foreground,
    brightWhite,
    cursor: appearance.cursor,
    cursorAccent: appearance.background,
    selectionBackground: isLight ? 'rgba(9, 105, 218, 0.22)' : 'rgba(56, 139, 253, 0.30)',
    selectionInactiveBackground: isLight ? 'rgba(9, 105, 218, 0.12)' : 'rgba(56, 139, 253, 0.16)',
  };
}
