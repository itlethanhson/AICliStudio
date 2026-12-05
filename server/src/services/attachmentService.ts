import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';

const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_STORED_ATTACHMENTS = 30;
const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;

export interface SavedAttachment {
  relativePath: string;
  filename: string;
  sizeBytes: number;
}

function cleanupOldAttachments(attachDir: string): void {
  try {
    const entries = fs.readdirSync(attachDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const full = path.join(attachDir, e.name);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const now = Date.now();
    entries.forEach((item, idx) => {
      if (idx >= MAX_STORED_ATTACHMENTS || now - item.mtimeMs > ATTACHMENT_TTL_MS) {
        try {
          fs.unlinkSync(item.full);
        } catch {
          // Ignore cleanup errors
        }
      }
    });
  } catch {
    // Ignore
  }
}

export function saveImageAttachment(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  input: { mimeType?: string; base64Data?: string }
): SavedAttachment {
  const mime = (input.mimeType ?? '').toLowerCase().trim();
  const ext = ALLOWED_IMAGE_MIMES[mime];
  if (!ext) {
    throw new Error('UNSUPPORTED_IMAGE_TYPE');
  }

  const rawBase64 = (input.base64Data ?? '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  if (!rawBase64) {
    throw new Error('EMPTY_IMAGE_DATA');
  }

  const buf = Buffer.from(rawBase64, 'base64');
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
    throw new Error('IMAGE_TOO_LARGE');
  }

  const realRoot = fs.realpathSync.native(workspaceRoot);
  const aicliCheck = guard.resolveInsideWorkspace(realRoot, '.aiclistudio');
  if (!aicliCheck.ok && aicliCheck.reason !== 'PATH_NOT_FOUND') {
    throw new Error(aicliCheck.reason);
  }

  const attachDir = path.join(realRoot, '.aiclistudio', 'attachments');
  fs.mkdirSync(attachDir, { recursive: true });

  const dirCheck = guard.resolveInsideWorkspace(realRoot, '.aiclistudio/attachments');
  if (!dirCheck.ok) {
    throw new Error(dirCheck.reason);
  }

  cleanupOldAttachments(dirCheck.realPath);

  const filename = `img-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
  const targetFull = path.join(dirCheck.realPath, filename);
  fs.writeFileSync(targetFull, buf);

  return {
    relativePath: `.aiclistudio/attachments/${filename}`,
    filename,
    sizeBytes: buf.length,
  };
}
