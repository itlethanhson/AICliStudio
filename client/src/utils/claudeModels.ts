export const CLAUDE_MODEL_ALIASES = ['opus', 'fable', 'sonnet', 'haiku'] as const;

// Used until Claude Code has cached its model list on this machine.
const FALLBACK_IDS: Record<string, string> = {
  opus: 'claude-opus-5-6',
  fable: 'claude-fable-5-2',
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
};

/** "opus" or "claude-opus-5-6" -> "Opus 5.6". Names it does not recognise are returned unchanged. */
export function claudeModelLabel(model: string, latestIds: Record<string, string> = {}): string {
  const [, name, context] = model.match(/^(.*?)(\[1m\])?$/i)!;
  const id = latestIds[name.toLowerCase()] || FALLBACK_IDS[name.toLowerCase()] || name;
  const m = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i);
  if (!m) return model;
  const version = m[3] ? `${m[2]}.${m[3]}` : m[2];
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${version}${context ? ' (1M)' : ''}`;
}
