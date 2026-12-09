import { readFile } from "node:fs/promises";

export class CredentialsConfigError extends Error {}

/** Parse only the two supported strings; never include file contents in errors. */
export function parseCredentials(text) {
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new CredentialsConfigError("本地凭据配置不是有效 JSON，请检查引号、逗号及反斜杠转义。"); }

  if (value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some(key => key !== "username" && key !== "password") ||
    (value.username !== undefined && typeof value.username !== "string") ||
    (value.password !== undefined && typeof value.password !== "string")) {
    throw new CredentialsConfigError("本地凭据配置只支持 username 和 password 两个字符串字段。");
  }

  return { username: (value.username ?? "").trim(), password: value.password ?? "" };
}

export async function readLocalCredentials(file = new URL("./credentials.local.json", import.meta.url)) {
  let text;
  try { text = await readFile(file, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return { username: "", password: "" };
    throw new CredentialsConfigError("无法读取本地凭据配置，请检查文件权限。");
  }

  return parseCredentials(text);
}

/** Filled configuration fields bypass prompts; empty fields are asked locally. */
export async function resolveCredentials(saved, prompts) {
  const username = saved.username || (await prompts.username()).trim();
  const password = saved.password || await prompts.password();
  if (!username || !password) throw new CredentialsConfigError("用户名和密码不能为空。");

  return { username, password };
}
