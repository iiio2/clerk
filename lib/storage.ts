import process from "node:process";
import fs from "node:fs/promises";
import path from "node:path";

export const DATA_DIR = path.join(process.cwd(), "data");
export const UPLOADS_ROOT = path.join(DATA_DIR, "uploads");

export function uploadsDir(docId: string): string {
  return path.join(UPLOADS_ROOT, docId);
}

export function originalPath(docId: string, ext: string): string {
  const clean = ext.startsWith(".") ? ext.slice(1) : ext;
  return path.join(uploadsDir(docId), `original.${clean}`);
}

export function pagePngPath(docId: string, pageNum: number): string {
  const padded = String(pageNum).padStart(4, "0");
  return path.join(uploadsDir(docId), `page-${padded}.png`);
}

export async function ensureDocDir(docId: string): Promise<void> {
  await fs.mkdir(uploadsDir(docId), { recursive: true });
}

export async function writeBufferAtomic(filePath: string, buf: Buffer): Promise<void> {
  const tmp = `${filePath}.tmp`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, filePath);
}

export async function readFileBuffer(filePath: string): Promise<Buffer> {
  return fs.readFile(filePath);
}
