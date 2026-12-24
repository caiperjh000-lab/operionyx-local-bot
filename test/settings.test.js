// .env의 값이 이상할 때: 조용히 다른 뜻으로 받아들이지 않고, 기본값을 쓰거나 켜지 않고 까닭을 알린다.
// 특히 보안 장치는 오타 하나로 말없이 꺼지면 안 된다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-settings-"));
fs.mkdirSync(path.join(tmp, "ws"));
const NAMES = fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8").split(/\r?\n/).map((l) => /^#?\s?([A-Z][A-Z0-9_]+)=/.exec(l)?.[1]).filter(Boolean);

/** 봇을 켜지 않고 설정만 읽게 한다. 돌려주는 값: { status, out } */
function load(more) {
  const env = { ...process.env };
  for (const k of [...NAMES, "NODE_TEST_CONTEXT"]) delete env[k];
  Object.assign(env, {
    DISCORD_BOT_TOKEN: "test-token", ALLOWED_USER_IDS: "1", CLAUDE_BIN: process.execPath,
    WORKING_DIR: path.join(tmp, "ws"), STATE_DIR: path.join(tmp, "state"), CLAUDE_CONFIG_DIR: path.join(tmp, "claude"), ...more,
  });
  const code = `const b = await import(${JSON.stringify(new URL("../bot.js", import.meta.url).href)}); console.log(String(b.statusReport("x"))); console.log(b.settingsSummary());`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: tmp, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test("켬·끔 설정에 오타가 있으면 말없이 끄지 않고, 켜지 않고 알려준다", () => {
  for (const [k, v] of [["SANDBOX", "ture"], ["REDACT_SECRETS", "켬"], ["APPROVAL_TOTP", "예"], ["VERIFY_FINAL_FIX", "yess"]]) {
    const r = load({ [k]: v });
    assert.equal(r.status, 1, `${k}=${v}\n${r.out}`);
    assert.ok(r.out.includes(k) && r.out.includes(v), r.out);
    assert.match(r.out, /on.*off/s, "쓸 수 있는 값을 알려줌");
  }
});

test("켬·끔 설정: 쓰던 값은 대소문자와 상관없이 그대로 되고, 비워 두면 기본값이다", () => {
  assert.match(load({ REDACT_SECRETS: "" }).out, /비밀값 가리기 켬/);
  assert.match(load({ REDACT_SECRETS: " " }).out, /비밀값 가리기 켬/);
  for (const v of ["on", "TRUE", "yes", "1"]) assert.match(load({ REDACT_SECRETS: v }).out, /비밀값 가리기 켬/, v);
  for (const v of ["Off", "false", "NO", "0"]) assert.match(load({ REDACT_SECRETS: v }).out, /비밀값 가리기 끔/, v);
});

test("숫자 설정: 비워 두면 기본값, 숫자가 아니거나 범위를 벗어나면 켜지 않고 알려준다", () => {
  assert.equal(load({ TIMEOUT_SEC: "", MAX_TURNS: "", REVIEW_MAX_TURNS: "", ARBITER_MAX_TURNS: "" }).status, 0);
  // 30분, 0, 너무 큰 값: 예전에는 30초로 읽거나, 1초 만에 끊거나, 시작하자마자 끊었다
  for (const [k, v] of [["TIMEOUT_SEC", "30분"], ["TIMEOUT_SEC", "0"], ["TIMEOUT_SEC", "3000000"], ["MAX_TURNS", "많이"], ["MAX_TURNS", "0"], ["DAILY_RUN_LIMIT", "-1"], ["PROGRESS_REPORT_SEC", "3000000"], ["APPROVAL_TIMEOUT_SEC", "3000000"]]) {
    const r = load({ [k]: v });
    assert.equal(r.status, 1, `${k}=${v}\n${r.out}`);
    assert.ok(r.out.includes(k), r.out);
  }
});

test("검토·중재 방식: 대소문자는 가리지 않고, 모르는 값이면 켜지 않고 알려준다", () => {
  assert.match(load({ REVIEW_MODE: "Always", ARBITER_MODE: "OFF" }).out, /검토 모드: 항상 · 중재자 끔/);
  assert.match(load({ REVIEW_MODE: "", ARBITER_MODE: "" }).out, /검토 모드: `!검토`를 붙였을 때만 · 중재자 켬/);
  for (const [k, v] of [["REVIEW_MODE", "alway"], ["ARBITER_MODE", "꺼짐"]]) {
    const r = load({ [k]: v });
    assert.equal(r.status, 1, `${k}=${v}\n${r.out}`);
    assert.ok(r.out.includes(k), r.out);
  }
});

test("모든 셸 명령을 뜻하는 Bash(*)는 Bash와 똑같이 다룬다", () => {
  const remote = { REMOTE: "on", APPROVALS: "on", TOTP_SECRET: "JBSWY3DPEHPK3PXP" };
  assert.equal(load({ ...remote, ALLOWED_TOOLS: "Read,Bash(npm test *)" }).status, 0);
  for (const t of ["Bash(*)", "Bash( * )", "Bash(:*)", "Bash(sudo ssh *)", "Bash(ssh.exe *)"]) {
    const r = load({ ...remote, ALLOWED_TOOLS: `Read,${t}` });
    assert.equal(r.status, 1, `${t}\n${r.out}`);
    assert.match(r.out, /ALLOWED_TOOLS/);
  }
  for (const k of ["REVIEW_TOOLS", "ARBITER_TOOLS"]) assert.equal(load({ [k]: "Read,Bash(*)" }).status, 1, k);
  assert.match(load({ ALLOWED_TOOLS: "Read,Bash(*)" }).out, /범위 없는 Bash/);
});
