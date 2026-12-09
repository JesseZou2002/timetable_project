const CWL_ORIGIN = "https://authentication.ubc.ca";

const STAGES = {
  username: "填写用户名", password: "填写密码", submit: "点击 Login 提交表单",
};

export class CwlLoginError extends Error {}

function assertOfficialOrigin(page) {
  if (new URL(page.url()).origin !== CWL_ORIGIN) {
    throw new CwlLoginError("当前页面不在 UBC 官方认证域名，已停止自动填写。");
  }
}

function safeFailure(error) {
  if (error?.name === "TimeoutError") return "操作超时，页面可能已改变或尚未就绪";
  // Inspect known error patterns only; never include original messages, which
  // can contain the argument passed to fill() (including the password).
  if (/closed|has been disposed/i.test(String(error?.message))) return "浏览器或标签页已关闭";
  if (/strict mode violation/i.test(String(error?.message))) return "定位到多个表单元素，无法唯一选择";
  return "页面元素不可操作或导航发生变化";
}

/** Uses the actual official form names; does not validate or retry a password. */
export async function submitCwlLogin(page, username, password) {
  let stage = "username";
  try {
    assertOfficialOrigin(page);
    // :visible avoids hidden duplicate forms. A second visible match fails
    // explicitly instead of guessing which form should receive credentials.
    await page.locator('input[name="j_username"]:visible').fill(username, { timeout: 15000 });

    stage = "password";
    assertOfficialOrigin(page);
    await page.locator('input[name="j_password"][type="password"]:visible').fill(password, { timeout: 15000 });

    stage = "submit";
    assertOfficialOrigin(page);
    // MFA and success are handled by the common login wait, rather than
    // treating click navigation timing as evidence of failed credentials.
    await page.getByRole("button", { name: "Login", exact: true }).click({ timeout: 15000, noWaitAfter: true });
  } catch (error) {
    if (error instanceof CwlLoginError) throw error;
    throw new CwlLoginError(`CWL 自动登录在“${STAGES[stage]}”步骤未完成：${safeFailure(error)}。`);
  }
}
