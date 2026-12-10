import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const defaultDir = fileURLToPath(new URL("../../data/workday-exports/", import.meta.url));

export function optionsFromArgs(args) {
  const { values } = parseArgs({ args, options: {
    "init-only": { type: "boolean" },
    file: { type: "string" },
    dir: { type: "string" },
    "allow-incomplete": { type: "boolean" },
  } });
  const initOnly = values["init-only"] ?? false;
  const allowIncomplete = values["allow-incomplete"] ?? false;
  if (values.file !== undefined && values.dir !== undefined) {
    throw new Error("Choose either --file or --dir.");
  }
  if (initOnly && (values.file !== undefined || values.dir !== undefined || allowIncomplete)) {
    throw new Error("--init-only cannot be combined with import options.");
  }
  if (values.file === "" || values.dir === "") throw new Error("Provide a path for --file or --dir.");
  return { initOnly, file: values.file, dir: values.dir ?? defaultDir, allowIncomplete };
}

export async function selectLatestExports(dir) {
  const latest = new Map();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = /^((?:UBC-[VO])-[A-Za-z0-9-]+)-(\d+)\.json$/.exec(entry.name);
    if (!match) continue;
    const [, group, stamp] = match;
    const timestamp = BigInt(stamp);
    const previous = latest.get(group);
    if (!previous || timestamp > previous.timestamp ||
        (timestamp === previous.timestamp && entry.name < previous.name)) {
      latest.set(group, { name: entry.name, timestamp });
    }
  }
  return [...latest.keys()].sort().map(group => resolve(dir, latest.get(group).name));
}

function databaseUrl() {
  if (process.env.DATABASE_URL === undefined) {
    try {
      loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("Set DATABASE_URL in the environment or copy .env.example to .env.");
  }
  return process.env.DATABASE_URL;
}

async function readExport(file) {
  try {
    const contents = await readFile(file, "utf8");
    return JSON.parse(contents.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Cannot read Workday JSON export ${file}: ${error.message}`);
  }
}

export async function main(args = process.argv.slice(2)) {
  const options = optionsFromArgs(args);
  const connectionString = databaseUrl();
  const { createDbPool, ensureSchema, importWorkdayExport } = await import("../../dist/db/index.js");
  const db = createDbPool(connectionString);
  try {
    if (options.initOnly) {
      await ensureSchema(db);
      console.log("PostgreSQL catalog schema is ready.");
      return;
    }

    const files = options.file === undefined ? await selectLatestExports(options.dir) : [resolve(options.file)];
    let imported = 0;
    for (const file of files) {
      const payload = await readExport(file);
      if (options.file === undefined && payload?.complete === false && !options.allowIncomplete) {
        console.log(`Skipping incomplete Workday export ${file}.`);
        continue;
      }
      try {
        const summary = await importWorkdayExport(db, payload, { sourceFile: file, allowIncomplete: options.allowIncomplete });
        console.log(`Imported ${file} (${summary.complete ? "complete" : "incomplete"})`, summary);
        imported++;
      } catch (error) {
        if (error.code === "42P01") {
          throw new Error("PostgreSQL catalog tables are missing. Run npm run db:init first.");
        }
        throw new Error(`Cannot import Workday export ${file}: ${error.message}`);
      }
    }
    if (imported === 0) {
      throw new Error(`No eligible Workday exports in ${resolve(options.dir)}. Provide --file or enable --allow-incomplete for incomplete exports.`);
    }
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
