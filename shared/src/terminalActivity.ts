type Phase = 'idle' | 'running' | 'permission' | 'done' | 'error' | 'unknown';
interface Activity { phase: Phase; start: number; end: number }

export const activityLabel: Record<Phase, string> = {
  idle: 'Sẵn sàng', running: 'Đang chạy', permission: 'Chờ chọn', done: 'Đã xong',
  error: 'Lỗi', unknown: 'Chưa rõ',
};

// Only infer readiness from a live empty input with a known CLI footer.
// Silence alone (including a slow network or a long tool call) proves nothing.
function readyPrompt(tail: string) {
  const lines = tail.trimEnd().split('\n').slice(-6);
  let input = lines.length - 1;
  while (input >= 0 && !/^\s*[›❯>]/.test(lines[input])) input--;
  return input >= 0 && /^\s*[›❯>]\s*(?:Ask Codex to do anything)?\s*$/i.test(lines[input])
    && /(?:\? for shortcuts|for agents|shift\+tab to cycle|ctrl\+.*shortcuts)/i.test(lines.slice(input + 1).join('\n'));
}
const busy = /\b(?:esc to (?:interrupt|stop)|ctrl\+c to interrupt|press esc to cancel)\b/i;

export class TerminalActivity {
  private listeners = new Set<() => void>();
  private value: Activity = { phase: 'idle', start: 0, end: 0 };
  private sawBusy = false;
  private completedScreen = '';
  get = () => this.value;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private change(phase: Phase, start = this.value.start) {
    if (phase === this.value.phase && start === this.value.start) return;
    this.value = { phase, start, end: phase === 'done' || phase === 'error' ? Date.now() : 0 };
    this.listeners.forEach(fn => fn());
  }

  reset() {
    this.sawBusy = false;
    this.completedScreen = '';
    this.change('idle', 0);
  }

  start() {
    this.sawBusy = false;
    this.completedScreen = '';
    this.change('running', Date.now());
  }

  observe(screen: string, menu: boolean) {
    const tail = screen.trimEnd().split('\n').slice(-9).join('\n');
    if (menu) {
      this.sawBusy = false;
      this.completedScreen = '';
      this.change('permission', this.value.end ? 0 : this.value.start);
    } else if (busy.test(tail)) {
      this.sawBusy = true;
      this.completedScreen = '';
      this.change('running', this.value.end || !this.value.start ? Date.now() : this.value.start);
    } else if (/^\s*(?:■ |Error:|API Error:|⚠ Error:)/im.test(tail)) {
      this.sawBusy = false;
      this.change('error');
    } else if (readyPrompt(tail)) {
      if (this.sawBusy) {
        this.sawBusy = false;
        this.completedScreen = screen;
        this.change('done');
      } else if (this.value.phase === 'running' || this.value.phase === 'unknown' || this.value.phase === 'permission') {
        // An empty prompt is enough to clear the timer, but not to run queued input.
        this.reset();
      }
    } else if (this.value.phase === 'permission' || this.value.phase === 'running') {
      this.change('unknown');
    }
  }

  canDispatch(screen: string) {
    return this.value.phase === 'done' && screen !== '' && this.completedScreen === screen;
  }
}

export function unreadRows(previous: number, added: number, distance: number) {
  return Math.max(0, Math.min(previous + Math.max(0, added), distance));
}
