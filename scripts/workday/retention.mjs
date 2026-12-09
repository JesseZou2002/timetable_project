import { readdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";

export function slugifyTerm(term) {
  return term.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "term";
}

export async function removeIfPresent(file) {
  try {
    await unlink(file);
    return true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return false;
  }
}

export async function pruneOldExports({ dir, campus, term, keep = 2, keepFile }) {
  const prefix = `${campus}-${slugifyTerm(term)}-`;
  const exports = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
    const match = /^(\d+)\.json$/.exec(entry.name.slice(prefix.length));
    if (match) exports.push({ file: resolve(dir, entry.name), timestamp: BigInt(match[1]) });
  }
  if (exports.length <= keep) return [];

  const protectedPath = keepFile === undefined ? undefined : resolve(keepFile);
  const protectedCount = exports.some(({ file }) => file === protectedPath) ? 1 : 0;
  const candidates = exports.filter(({ file }) => file !== protectedPath);
  candidates.sort((a, b) => a.timestamp === b.timestamp ? 0 : a.timestamp > b.timestamp ? -1 : 1);

  const deleted = [];
  for (const { file } of candidates.slice(Math.max(0, keep - protectedCount))) {
    if (await removeIfPresent(file)) deleted.push(file);
    await removeIfPresent(`${file}.partial.json`);
  }
  return deleted;
}
