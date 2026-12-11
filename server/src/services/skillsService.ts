import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type SkillScope = 'shared' | 'agy' | 'claude' | 'codex';

export interface SkillInventoryItem {
  id: string;
  name: string;
  description: string;
  sourceCli: SkillScope;
  sourcePath: string;
  installedIn: SkillScope[];
  linkedIn: SkillScope[];
}

export type SkillRootsMap = Record<SkillScope, string>;

export function getDefaultSkillRoots(homeDir = os.homedir()): SkillRootsMap {
  return {
    shared: path.join(homeDir, '.agents', 'skills'),
    agy: path.join(homeDir, '.gemini', 'config', 'skills'),
    claude: path.join(homeDir, '.claude', 'skills'),
    codex: path.join(homeDir, '.codex', 'skills'),
  };
}

function parseSkillFrontmatter(skillMdPath: string, fallbackId: string): { name: string; description: string } {
  try {
    const fd = fs.openSync(skillMdPath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const text = buf.subarray(0, bytes).toString('utf8');
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!fmMatch) {
      return { name: fallbackId, description: '' };
    }
    const fm = fmMatch[1];
    const nameMatch = /^name:\s*(.+)$/m.exec(fm);
    const descMatch = /^description:\s*(.+)$/m.exec(fm);
    const clean = (s?: string) => (s ? s.trim().replace(/^['"]|['"]$/g, '') : '');
    return {
      name: clean(nameMatch?.[1]) || fallbackId,
      description: clean(descMatch?.[1]),
    };
  } catch {
    return { name: fallbackId, description: '' };
  }
}

export function listSkillsInventory(roots: SkillRootsMap = getDefaultSkillRoots()): {
  roots: SkillRootsMap;
  skills: SkillInventoryItem[];
} {
  const scopes: SkillScope[] = ['agy', 'claude', 'codex', 'shared'];
  const byId = new Map<string, SkillInventoryItem>();

  for (const scope of scopes) {
    const dir = roots[scope];
    if (!dir || !fs.existsSync(dir)) continue;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }

    for (const id of entries) {
      if (id.startsWith('.')) continue;
      const fullPath = path.join(dir, id);
      let isLink = false;
      try {
        const lst = fs.lstatSync(fullPath);
        isLink = lst.isSymbolicLink();
        const st = fs.statSync(fullPath);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }

      const skillMd = path.join(fullPath, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;

      let existing = byId.get(id);
      if (!existing) {
        const meta = parseSkillFrontmatter(skillMd, id);
        existing = {
          id,
          name: meta.name,
          description: meta.description,
          sourceCli: scope,
          sourcePath: fullPath,
          installedIn: [],
          linkedIn: [],
        };
        byId.set(id, existing);
      } else if (!isLink && existing.linkedIn.includes(existing.sourceCli)) {
        existing.sourceCli = scope;
        existing.sourcePath = fullPath;
      }

      if (!existing.installedIn.includes(scope)) {
        existing.installedIn.push(scope);
      }
      if (isLink && !existing.linkedIn.includes(scope)) {
        existing.linkedIn.push(scope);
      } else if (!isLink && !existing.linkedIn.includes(existing.sourceCli)) {
        // Real directory takes precedence as canonical source
        existing.sourceCli = scope;
        existing.sourcePath = fullPath;
      }
    }
  }

  const skills = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  return { roots, skills };
}

export function readSkillMarkdown(
  skillId: string,
  roots: SkillRootsMap = getDefaultSkillRoots()
): { id: string; content: string; sourcePath: string } {
  const safeId = path.basename(skillId.trim());
  if (!safeId || safeId !== skillId.trim() || safeId.startsWith('.')) {
    throw new Error('INVALID_SKILL_ID');
  }
  const { skills } = listSkillsInventory(roots);
  const found = skills.find((s) => s.id === safeId);
  if (!found) {
    throw new Error('SKILL_NOT_FOUND');
  }
  const mdPath = path.join(found.sourcePath, 'SKILL.md');
  const raw = fs.readFileSync(mdPath, 'utf8');
  return {
    id: safeId,
    content: raw.slice(0, 65_536),
    sourcePath: mdPath,
  };
}

export function toggleSkillSync(
  skillId: string,
  targetScope: SkillScope,
  enabled: boolean,
  roots: SkillRootsMap = getDefaultSkillRoots()
): { ok: boolean; skills: SkillInventoryItem[] } {
  const safeId = path.basename(skillId.trim());
  if (!safeId || safeId !== skillId.trim() || safeId.startsWith('.')) {
    throw new Error('INVALID_SKILL_ID');
  }
  const targetDir = roots[targetScope];
  if (!targetDir) {
    throw new Error('INVALID_TARGET_SCOPE');
  }
  const { skills } = listSkillsInventory(roots);
  const found = skills.find((s) => s.id === safeId);
  if (!found) {
    throw new Error('SKILL_NOT_FOUND');
  }

  const destPath = path.join(targetDir, safeId);
  if (enabled) {
    fs.mkdirSync(targetDir, { recursive: true });
    if (!fs.existsSync(destPath)) {
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(found.sourcePath, destPath, linkType);
    }
  } else {
    if (fs.existsSync(destPath)) {
      const lst = fs.lstatSync(destPath);
      if (!lst.isSymbolicLink()) {
        throw new Error('CANNOT_REMOVE_ORIGINAL_SKILL_DIR');
      }
      fs.rmSync(destPath, { recursive: false, force: true });
    }
  }

  return { ok: true, skills: listSkillsInventory(roots).skills };
}
