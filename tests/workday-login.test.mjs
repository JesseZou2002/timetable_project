import test from "node:test";
import assert from "node:assert/strict";
import { CwlLoginError, submitCwlLogin } from "../scripts/workday/login.mjs";

const FAKE_USER = "test-user-not-an-account";
const FAKE_SECRET = "SYNTHETIC-SECRET-DO-NOT-LOG";

function fakePage({ failAt, name = "Error", message = "Element is not editable", origins } = {}) {
  const actions = [];
  let originChecks = 0;
  const perform = stage => {
    actions.push(stage);
    if (failAt === stage) { const error = new Error(`${message}: fill('${FAKE_SECRET}')`); error.name = name; throw error; }
  };
  return {
    actions,
    url: () => origins?.[originChecks++] ?? "https://authentication.ubc.ca/idp/profile/SAML2/POST/SSO?execution=test",
    locator(selector) {
      return { async fill(value) {
        if (selector.includes("j_username")) { assert.equal(value, FAKE_USER); perform("username"); }
        else { assert.match(selector, /j_password/); assert.equal(value, FAKE_SECRET); perform("password"); }
      } };
    },
    getByRole(role, options) {
      assert.equal(role, "button"); assert.equal(options.name, "Login");
      return { async click(options) { assert.equal(options.noWaitAfter, true); perform("submit"); } };
    },
  };
}

test("CWL login fills the official form and submits once without waiting for navigation", async () => {
  const page = fakePage();
  await submitCwlLogin(page, FAKE_USER, FAKE_SECRET);
  assert.deepEqual(page.actions, ["username", "password", "submit"]);
});

test("each failed login stage is identified without disclosing credentials or raw error text", async () => {
  for (const [failAt, expected] of [["username", "填写用户名"], ["password", "填写密码"], ["submit", "点击 Login"]]) {
    const page = fakePage({ failAt, name: "TimeoutError" });
    await assert.rejects(submitCwlLogin(page, FAKE_USER, FAKE_SECRET), error => {
      assert.ok(error instanceof CwlLoginError);
      assert.ok(error.message.includes(expected));
      assert.match(error.message, /操作超时/);
      assert.ok(!error.message.includes(FAKE_SECRET));
      assert.ok(!error.message.includes(FAKE_USER));
      assert.ok(!error.message.includes("Element is not editable"));
      return true;
    });
    assert.equal(page.actions.filter(action => action === failAt).length, 1);
  }
});

test("credentials are not filled on an untrusted origin, including a redirect between fields", async () => {
  const initiallyWrong = fakePage({ origins: ["https://authentication.ubc.ca.evil.example/"] });
  await assert.rejects(submitCwlLogin(initiallyWrong, FAKE_USER, FAKE_SECRET), /官方认证域名/);
  assert.deepEqual(initiallyWrong.actions, []);
  const redirected = fakePage({ origins: ["https://authentication.ubc.ca/login", "https://evil.example/"] });
  await assert.rejects(submitCwlLogin(redirected, FAKE_USER, FAKE_SECRET), /官方认证域名/);
  assert.deepEqual(redirected.actions, ["username"]);
});
