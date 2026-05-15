import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import formidable from "formidable";
import type { NextApiRequest, NextApiResponse } from "next";

import { ApiError, methodHandler } from "@/lib/api";
import { getDb, ensureMigrated } from "@/lib/db";
import { spawnIngest } from "@/lib/ingest";
import { ensureDocDir, originalPath, writeBufferAtomic } from "@/lib/storage";

export const config = {
  api: { bodyParser: false, responseLimit: false },
};

const MAX_BYTES = 50 * 1024 * 1024;

async function parseMultipart(req: NextApiRequest) {
  const form = formidable({
    multiples: false,
    maxFileSize: MAX_BYTES,
    keepExtensions: true,
  });
  return new Promise<{ fields: formidable.Fields; files: formidable.Files }>((resolve, reject) => {
    form.parse(req, (err, fields, files) => {
      if (err) return reject(err);
      resolve({ fields, files });
    });
  });
}

function firstString(v: string | string[] | undefined): string | undefined {
  if (Array.isArray(v)) return v[0];
  return v;
}

function firstFile(f: formidable.File | formidable.File[] | undefined): formidable.File | undefined {
  if (Array.isArray(f)) return f[0];
  return f;
}

async function handle(req: NextApiRequest, res: NextApiResponse) {
  await ensureMigrated();
  const { fields, files } = await parseMultipart(req);
  const matterId = firstString(fields.matter_id);
  if (!matterId) throw new ApiError(400, "missing_matter_id");

  const file = firstFile(files.file);
  if (!file) throw new ApiError(400, "missing_file");

  const db = getDb();
  const matter = await db.execute({
    sql: "SELECT id FROM matters WHERE id = ?",
    args: [matterId],
  });
  if (matter.rows.length === 0) throw new ApiError(404, "matter_not_found");

  const docId = randomUUID();
  await ensureDocDir(docId);

  const originalName = file.originalFilename ?? "upload";
  const ext = path.extname(originalName) || guessExtFromMime(file.mimetype) || ".bin";
  const dest = originalPath(docId, ext);
  const buf = await fs.readFile(file.filepath);
  await writeBufferAtomic(dest, buf);
  await fs.unlink(file.filepath).catch(() => {});

  const mime = file.mimetype ?? "application/octet-stream";
  await db.execute({
    sql: `INSERT INTO documents(id, matter_id, filename, mime, byte_size, status, storage_path)
          VALUES (?, ?, ?, ?, ?, 'uploaded', ?)`,
    args: [docId, matterId, originalName, mime, buf.byteLength, dest],
  });

  // Fire-and-forget ingest; client polls /api/ingest/status.
  spawnIngest(docId);

  res.status(202).json({ document_id: docId, status: "uploaded", filename: originalName });
}

function guessExtFromMime(mime: string | null | undefined): string | null {
  switch (mime) {
    case "application/pdf":
      return ".pdf";
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    default:
      return null;
  }
}

export default methodHandler({ POST: handle });
