// 진짜 Claude Code를 봇이 실제로 실행할 수 있는지 확인한다 (로그인 없이).
// 로그인이 안 돼 있으니 "로그인하세요" 같은 답이 오면 정상이다. 실행 자체가 안 되면 실패.
// 쓰는 법: node tools/real-claude-smoke.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-real-smoke-"));
fs.mkdirSync(path.join(tmp, "ws"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "smoke-test-token-value",
  ALLOWED_USER_IDS: "1",
  WORKING_DIR: path.join(tmp, "ws"),
  STATE_DIR: path.join(tmp, "state"),
  PROGRESS_REPORT_SEC: "0",
});
delete process.env.TOTP_SECRET;
const bot = await import("../bot.js");
const out = [];
await bot.handleMessage({
  text: "안녕", channelId: "c1", authorId: "1", attachments: [],
  reply: async (t) => out.push(String(t)), send: async (t) => out.push(String(t)), typing: () => () => {},
});
const text = out.join("\n");
console.log("봇의 답:\n" + text);
if (!text.trim()) { console.error("답이 없습니다."); process.exit(1); }
if (/봇 내부 오류|ENOENT|EFTYPE|EACCES|spawn /i.test(text)) { console.error("Claude Code를 실행하지 못했습니다."); process.exit(1); }
if (/unknown option|unrecognized|invalid (option|argument)|error: option/i.test(text)) { console.error("Claude Code가 봇이 넘긴 옵션을 받아들이지 않았습니다."); process.exit(1); }
console.log("\nClaude Code 실행 확인 (로그인만 하면 됨).");
process.exit(0);
