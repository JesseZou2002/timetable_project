import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { optionsFromArgs, saveFinalReport } from "../scripts/workday/export.mjs";
import { pruneOldExports, slugifyTerm } from "../scripts/workday/retention.mjs";

const campus = "UBC-V";
const term = "2026-27 Winter Term 1";
const args = ["--campus", campus, "--term", term];
const prefix = "UBC-V-2026-27-Winter-Term-1";
const complete = { complete: true };

async function withExportDirectory(run) {
  const dir = await mkdtemp(join(tmpdir(), "workday-retention-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function createFiles(dir, names) {
  await Promise.all(names.map(name => writeFile(join(dir, name), "{}")));
}

test("term slugs keep ASCII letters and digits and have a nonempty fallback", () => {
  assert.equal(slugifyTerm(term), "2026-27-Winter-Term-1");
  assert.equal(slugifyTerm(" -- 2026/27   Winter__Term (1)! "), "2026-27-Winter-Term-1");
  assert.equal(slugifyTerm("学期!?"), "term");
});

test("output options distinguish the generated path and an explicit path", () => {
  const options = optionsFromArgs(args);
  assert.equal(options.usesDefaultOutput, true);
  assert.equal(dirname(options.output), resolve("data/workday-exports"));
  assert.match(basename(options.output), /^UBC-V-2026-27-Winter-Term-1-\d+\.json$/);

  const custom = optionsFromArgs([...args, "--output", "custom.json"]);
  assert.equal(custom.usesDefaultOutput, false);
  assert.equal(custom.output, resolve("custom.json"));
});

test("the third complete default export leaves the two newest files in its group", async () => {
  await withExportDirectory(async dir => {
    const names = [2, 10, 100].map(timestamp => `${prefix}-${timestamp}.json`);
    const unrelated = [
      "UBC-O-2026-27-Winter-Term-1-1.json",
      "UBC-O-2026-27-Winter-Term-1-2.json",
      "UBC-O-2026-27-Winter-Term-1-3.json",
      "UBC-V-2026-27-Winter-Term-2-1.json",
      "UBC-V-2026-27-Winter-Term-2-2.json",
      "UBC-V-2026-27-Winter-Term-2-3.json",
      "UBC-V-1794101162325.json",
      "UBC-V-2026-27-winter-Term-1-1.json",
      `${prefix}-1.json.partial.json`,
      `${prefix}-1.json.tmp`,
      `${prefix}-backup.json`,
    ];
    const options = optionsFromArgs(args);
    await createFiles(dir, unrelated);

    for (const name of names.slice(0, 2)) {
      await createFiles(dir, [`${name}.partial.json`]);
      await saveFinalReport({ ...options, output: join(dir, name) }, complete);
    }
    assert.deepEqual((await readdir(dir)).sort(), [...unrelated, ...names.slice(0, 2)].sort());

    await createFiles(dir, [`${names[0]}.partial.json`, `${names[2]}.partial.json`]);
    await saveFinalReport({ ...options, output: join(dir, names[2]) }, complete);
    assert.deepEqual((await readdir(dir)).sort(), [...unrelated, ...names.slice(1)].sort());
    assert.deepEqual(JSON.parse(await readFile(join(dir, names[2]), "utf8")), complete);
  });
});

test("pruning reserves one retention slot for the protected path even if it is older", async () => {
  await withExportDirectory(async dir => {
    const names = [1, 20, 300].map(timestamp => `${prefix}-${timestamp}.json`);
    await createFiles(dir, names);
    const deleted = await pruneOldExports({ dir, campus, term, keepFile: relative(process.cwd(), join(dir, names[0])) });
    assert.deepEqual(deleted, [join(dir, names[1])]);
    assert.deepEqual((await readdir(dir)).sort(), [names[0], names[2]].sort());
  });
});

test("incomplete default exports retain their checkpoints and older files", async () => {
  await withExportDirectory(async dir => {
    const names = [1, 2, 3].map(timestamp => `${prefix}-${timestamp}.json`);
    const output = join(dir, names[2]);
    const checkpoint = `${names[2]}.partial.json`;
    await createFiles(dir, [...names.slice(0, 2), checkpoint]);

    const report = { complete: false, stopReason: "requested-limit" };
    await saveFinalReport({ ...optionsFromArgs(args), output }, report);
    assert.deepEqual((await readdir(dir)).sort(), [...names, checkpoint].sort());
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), report);
  });
});

test("complete explicit exports remove only their own checkpoints", async () => {
  await withExportDirectory(async dir => {
    const names = [1, 2, 3, 4].map(timestamp => `${prefix}-${timestamp}.json`);
    const olderFiles = [...names.slice(0, 3), `${names[0]}.partial.json`];
    const options = optionsFromArgs([...args, "--output", join(dir, names[3])]);
    await createFiles(dir, [...olderFiles, `${names[3]}.partial.json`]);

    await saveFinalReport(options, complete);
    assert.deepEqual((await readdir(dir)).sort(), [...olderFiles, names[3]].sort());
  });
});

test("a final write error leaves older files and the current checkpoint in place", async () => {
  await withExportDirectory(async dir => {
    const names = [1, 2, 3, 4].map(timestamp => `${prefix}-${timestamp}.json`);
    const output = join(dir, names[3]);
    const checkpoint = `${names[3]}.partial.json`;
    await createFiles(dir, [...names.slice(0, 3), checkpoint]);
    await mkdir(`${output}.tmp`);

    await assert.rejects(saveFinalReport({ ...optionsFromArgs(args), output }, complete));
    assert.deepEqual((await readdir(dir)).sort(), [...names.slice(0, 3), checkpoint, `${names[3]}.tmp`].sort());
  });
});
