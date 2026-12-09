import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CredentialsConfigError, parseCredentials, readLocalCredentials, resolveCredentials } from "../scripts/workday/credentials.mjs";

const FAKE_PASSWORD = "  SYNTHETIC-SECRET-\\\"  ";

test("local JSON supports BOM, trims username and preserves password exactly", () => {
  assert.deepEqual(parseCredentials("\uFEFF" + JSON.stringify({ username: " test-user ", password: FAKE_PASSWORD })), {
    username: "test-user", password: FAKE_PASSWORD,
  });
});

test("configured credentials do not invoke either terminal prompt", async () => {
  const unexpected = () => { throw new Error("Should not prompt"); };
  assert.deepEqual(await resolveCredentials({ username: "test-user", password: FAKE_PASSWORD }, { username: unexpected, password: unexpected }), {
    username: "test-user", password: FAKE_PASSWORD,
  });
});

test("only missing fields prompt; blank answers are rejected", async () => {
  const unexpected = () => { throw new Error("Should not prompt"); };
  const result = await resolveCredentials({ username: "test-user", password: "" }, { username: unexpected, password: async () => FAKE_PASSWORD });
  assert.equal(result.password, FAKE_PASSWORD);
  const usernameOnly = await resolveCredentials({ username: "", password: FAKE_PASSWORD }, { username: async () => " test-user ", password: unexpected });
  assert.equal(usernameOnly.username, "test-user");
  await assert.rejects(resolveCredentials({ username: "", password: "" }, { username: async () => " ", password: async () => "" }), CredentialsConfigError);
});

test("malformed local configurations never echo the secret in error messages", () => {
  for (const raw of [
    `{"password":"${FAKE_PASSWORD}`, JSON.stringify({ username: "test-user", password: null }),
    JSON.stringify({ username: "test-user", password: FAKE_PASSWORD, unexpected: true }), "null", "[]",
  ]) {
    assert.throws(() => parseCredentials(raw), error => {
      assert.ok(error instanceof CredentialsConfigError);
      assert.ok(!error.message.includes(FAKE_PASSWORD));
      return true;
    });
  }
});

test("local reader handles a missing file and a synthetic config", async () => {
  const directory = await mkdtemp(join(tmpdir(), "timetable-credentials-test-"));
  const file = join(directory, "synthetic.json");
  assert.deepEqual(await readLocalCredentials(file), { username: "", password: "" });
  await writeFile(file, JSON.stringify({ username: "test-user", password: FAKE_PASSWORD }));
  assert.equal((await readLocalCredentials(file)).password, FAKE_PASSWORD);
});
