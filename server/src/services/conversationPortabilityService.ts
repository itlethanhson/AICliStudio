import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { APP_DATA_DIR } from '../config/config.js';
import { listAgyConversations, type AgyConversationItem } from './cliSettingsService.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
const IMPORTED_META_FILE = path.join(APP_DATA_DIR, 'imported-conversations.json');

export interface PortableBrainFile {
  relPath: string;
  contentBase64: string;
}

export interface PortableConversationBundle {
  version: 1;
  exportedAt: string;
  id: string;
  title: string;
  workspace?: string;
  workspacePaths?: string[];
  modified?: string;
  pinned?: boolean;
  pbBase64?: string;
  brainFiles: PortableBrainFile[];
}

export interface PortableBatchBundle {
  version: 1;
  kind: 'batch';
  exportedAt: string;
  items: PortableConversationBundle[];
}

export function getAntigravityBaseDir(): string {
  return process.env.AICLI_AGY_BASE_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}

export function getImportedMetaPath(): string {
  return process.env.AICLI_IMPORTED_CONVS_FILE || IMPORTED_META_FILE;
}

export function readImportedConversationMeta(): Record<string, AgyConversationItem> {
  const filePath = getImportedMetaPath();
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, AgyConversationItem>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveImportedConversationMeta(item: AgyConversationItem): void {
  const filePath = getImportedMetaPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = readImportedConversationMeta();
  existing[item.id.toLowerCase()] = item;
  fs.writeFileSync(filePath, JSON.stringify(existing, null, 2), 'utf8');
}

function collectBrainFiles(brainRoot: string): PortableBrainFile[] {
  if (!fs.existsSync(brainRoot)) return [];
  const files: PortableBrainFile[] = [];
  let totalBytes = 0;

  const walk = (dir: string, relPrefix: string) => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (dirent.name === 'node_modules' || dirent.name === '.git') continue;
      const fullPath = path.join(dir, dirent.name);
      const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        walk(fullPath, relPath);
      } else if (dirent.isFile()) {
        const buf = fs.readFileSync(fullPath);
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_BUNDLE_BYTES) {
          throw new Error('BUNDLE_TOO_LARGE');
        }
        files.push({ relPath, contentBase64: buf.toString('base64') });
      }
    }
  };

  walk(brainRoot, '');
  return files;
}

function buildSingleBundle(
  conversationId: string,
  meta?: AgyConversationItem
): PortableConversationBundle | null {
  const id = conversationId.trim();
  if (!UUID_RE.test(id)) {
    throw new Error('INVALID_CONVERSATION_ID');
  }

  const baseDir = getAntigravityBaseDir();
  const pbPath = path.join(baseDir, 'conversations', `${id}.pb`);
  const brainRoot = path.join(baseDir, 'brain', id);

  const hasPb = fs.existsSync(pbPath);
  const hasBrain = fs.existsSync(brainRoot);
  if (!hasPb && !hasBrain) {
    return null;
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    id,
    title: meta?.title || `Conversation ${id.slice(0, 8)}`,
    workspace: meta?.workspace,
    workspacePaths: meta?.workspacePaths,
    modified: meta?.modified,
    pinned: meta?.pinned,
    pbBase64: hasPb ? fs.readFileSync(pbPath).toString('base64') : undefined,
    brainFiles: collectBrainFiles(brainRoot),
  };
}

export async function exportConversationBundle(
  conversationId: string
): Promise<{ fileName: string; dataBase64: string; sizeBytes: number; title: string }> {
  const id = conversationId.trim();
  if (!UUID_RE.test(id)) {
    throw new Error('INVALID_CONVERSATION_ID');
  }

  const all = await listAgyConversations({ includeAll: true });
  const meta = all.find((c) => c.id.toLowerCase() === id.toLowerCase());
  const bundle = buildSingleBundle(id, meta);
  if (!bundle) {
    throw new Error('CONVERSATION_DATA_NOT_FOUND');
  }

  const jsonBuf = Buffer.from(JSON.stringify(bundle), 'utf8');
  const gzBuf = zlib.gzipSync(jsonBuf, { level: 6 });

  const slug = bundle.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const fileName = `${slug || 'conversation'}-${id.slice(0, 8)}.aicli-conv.gz`;

  return {
    fileName,
    dataBase64: gzBuf.toString('base64'),
    sizeBytes: gzBuf.byteLength,
    title: bundle.title,
  };
}

export async function exportPinnedConversationsBatch(options?: {
  workspace?: string;
  baseDir?: string;
  skipCli?: boolean;
}): Promise<{ fileName: string; dataBase64: string; sizeBytes: number; count: number }> {
  const all = await listAgyConversations({
    workspace: options?.workspace,
    includeAll: !options?.workspace,
    baseDir: options?.baseDir,
    skipCli: options?.skipCli,
  });
  const pinnedList = all.filter((c) => c.pinned);
  const items: PortableConversationBundle[] = [];

  for (const item of pinnedList) {
    const bundle = buildSingleBundle(item.id, item);
    if (bundle) items.push(bundle);
  }

  if (items.length === 0) {
    throw new Error('NO_PINNED_CONVERSATIONS_FOUND');
  }

  const batch: PortableBatchBundle = {
    version: 1,
    kind: 'batch',
    exportedAt: new Date().toISOString(),
    items,
  };

  const jsonBuf = Buffer.from(JSON.stringify(batch), 'utf8');
  if (jsonBuf.byteLength > MAX_BUNDLE_BYTES) {
    throw new Error('BUNDLE_TOO_LARGE');
  }
  const gzBuf = zlib.gzipSync(jsonBuf, { level: 6 });
  const dateTag = new Date().toISOString().slice(0, 10);

  return {
    fileName: `pinned-conversations-${dateTag}.aicli-conv.gz`,
    dataBase64: gzBuf.toString('base64'),
    sizeBytes: gzBuf.byteLength,
    count: items.length,
  };
}

function restoreSingleBundle(bundle: PortableConversationBundle): {
  id: string;
  title: string;
  restoredFiles: number;
} {
  if (!bundle || bundle.version !== 1 || !bundle.id || !UUID_RE.test(bundle.id)) {
    throw new Error('INVALID_BUNDLE_FORMAT');
  }

  const baseDir = getAntigravityBaseDir();
  const convDir = path.join(baseDir, 'conversations');
  const brainRoot = path.resolve(path.join(baseDir, 'brain', bundle.id));
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(brainRoot, { recursive: true });

  let restoredFiles = 0;

  if (bundle.pbBase64) {
    const pbBuf = Buffer.from(bundle.pbBase64, 'base64');
    fs.writeFileSync(path.join(convDir, `${bundle.id}.pb`), pbBuf);
    restoredFiles++;
  }

  if (Array.isArray(bundle.brainFiles)) {
    for (const file of bundle.brainFiles) {
      if (!file?.relPath || typeof file.relPath !== 'string' || typeof file.contentBase64 !== 'string') {
        throw new Error('INVALID_BRAIN_FILE_ENTRY');
      }
      const normalizedRel = file.relPath.replace(/\\/g, '/');
      if (normalizedRel.startsWith('/') || normalizedRel.includes('..')) {
        throw new Error('PATH_TRAVERSAL_REJECTED');
      }
      const targetPath = path.resolve(brainRoot, normalizedRel);
      const relCheck = path.relative(brainRoot, targetPath);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        throw new Error('PATH_TRAVERSAL_REJECTED');
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, Buffer.from(file.contentBase64, 'base64'));
      restoredFiles++;
    }
  }

  const pbPath = path.join(convDir, `${bundle.id}.pb`);
  const sizeStr = fs.existsSync(pbPath)
    ? `${Math.max(1, Math.round(fs.statSync(pbPath).size / 1024))} KB`
    : 'Imported';

  saveImportedConversationMeta({
    id: bundle.id,
    size: sizeStr,
    modified: bundle.modified || new Date().toISOString().slice(0, 16).replace('T', ' '),
    status: 'ide',
    title: bundle.title || `Imported ${bundle.id.slice(0, 8)}`,
    pinned: Boolean(bundle.pinned),
    workspace: bundle.workspace,
    workspacePaths: bundle.workspacePaths,
  });

  return {
    id: bundle.id,
    title: bundle.title || `Imported ${bundle.id.slice(0, 8)}`,
    restoredFiles,
  };
}

export function importConversationBundle(dataBase64: string): {
  ok: true;
  id: string;
  title: string;
  restoredFiles: number;
  importedCount: number;
} {
  const rawBuf = Buffer.from(dataBase64, 'base64');
  if (rawBuf.byteLength === 0 || rawBuf.byteLength > MAX_BUNDLE_BYTES) {
    throw new Error('INVALID_BUNDLE_SIZE');
  }

  const isGzip = rawBuf.byteLength >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
  const jsonBuf = isGzip ? zlib.gunzipSync(rawBuf) : rawBuf;
  const parsed = JSON.parse(jsonBuf.toString('utf8')) as
    | PortableConversationBundle
    | PortableBatchBundle;

  if (parsed && 'kind' in parsed && parsed.kind === 'batch' && Array.isArray(parsed.items)) {
    if (parsed.version !== 1 || parsed.items.length === 0) {
      throw new Error('INVALID_BUNDLE_FORMAT');
    }
    let totalFiles = 0;
    let firstId = '';
    for (const item of parsed.items) {
      const res = restoreSingleBundle(item);
      if (!firstId) firstId = res.id;
      totalFiles += res.restoredFiles;
    }
    return {
      ok: true,
      id: firstId,
      title: `${parsed.items.length} Pinned Conversations`,
      restoredFiles: totalFiles,
      importedCount: parsed.items.length,
    };
  }

  const single = restoreSingleBundle(parsed as PortableConversationBundle);
  return {
    ok: true,
    id: single.id,
    title: single.title,
    restoredFiles: single.restoredFiles,
    importedCount: 1,
  };
}
