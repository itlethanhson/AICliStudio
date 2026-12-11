import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  listSkillsInventory,
  readSkillMarkdown,
  toggleSkillSync,
  type SkillRootsMap,
} from '../../server/src/services/skillsService.js';

describe('skillsService', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  function makeRoots(): SkillRootsMap {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-skills-'));
    tmpDirs.push(base);
    const roots: SkillRootsMap = {
      shared: path.join(base, 'shared'),
      agy: path.join(base, 'agy'),
      claude: path.join(base, 'claude'),
      codex: path.join(base, 'codex'),
    };
    Object.values(roots).forEach((d) => fs.mkdirSync(d, { recursive: true }));
    return roots;
  }

  it('lists skills with frontmatter, reads SKILL.md, and toggles junction sync safely', () => {
    const roots = makeRoots();
    const skillDir = path.join(roots.agy, 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: demo-skill\ndescription: Demo skill description\n---\n# Demo\nHello world\n',
      'utf8'
    );

    let inv = listSkillsInventory(roots);
    expect(inv.skills).toHaveLength(1);
    expect(inv.skills[0].name).toBe('demo-skill');
    expect(inv.skills[0].description).toBe('Demo skill description');
    expect(inv.skills[0].sourceCli).toBe('agy');
    expect(inv.skills[0].installedIn).toEqual(['agy']);

    const doc = readSkillMarkdown('demo-skill', roots);
    expect(doc.content).toContain('# Demo');

    // Sync to claude & shared
    toggleSkillSync('demo-skill', 'claude', true, roots);
    const synced = toggleSkillSync('demo-skill', 'shared', true, roots);
    const item = synced.skills.find((s) => s.id === 'demo-skill');
    expect(item?.installedIn).toContain('claude');
    expect(item?.installedIn).toContain('shared');
    expect(item?.linkedIn).toContain('claude');
    expect(item?.linkedIn).toContain('shared');

    // Removing original dir should be blocked
    expect(() => toggleSkillSync('demo-skill', 'agy', false, roots)).toThrow(/CANNOT_REMOVE_ORIGINAL_SKILL_DIR/);

    // Removing junction link succeeds
    const afterRemove = toggleSkillSync('demo-skill', 'claude', false, roots);
    expect(afterRemove.skills[0].installedIn).not.toContain('claude');
  });
});
