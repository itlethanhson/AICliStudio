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
