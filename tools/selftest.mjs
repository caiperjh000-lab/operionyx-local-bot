// 봇이 제대로 동작하는지 한 번에 확인하는 도구.
//
//   node tools/selftest.mjs check   설정 점검 (무료): .env, 디스코드 토큰·권한, Claude 로그인, 작업 폴더
//   node tools/selftest.mjs flow    흐름 시험 (무료): 가짜 Claude로 오너→리뷰어→중재자의 모든 경우를 돌림
//   node tools/selftest.mjs real    실제 Claude 시험 (사용량 듦): 임시 폴더에서 오너, !검토, 중재자, 테스트 실행 권한을 확인
//   node tools/selftest.mjs all     위 셋을 차례로
//   node tools/selftest.mjs login   (설치 도우미가 쓰는 내부 명령) Claude에 로그인돼 있는지만 종료 값으로 알려줌
//
// 실제 Claude 시험은 내 작업 폴더와 디스코드를 건드리지 않습니다. 임시 폴더에서 돌리고 끝나면 지웁니다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { childEnv } from "../security.js";
import { requireNode } from "../version.js";
import { inviteUrl } from "../scripts/setup.js";
import { normalizeBaseUrl } from "../local-agent.js";

requireNode();

const BOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const IS_WIN = process.platform === "win32";
const mode = process.argv[2] || "check";
if (!["check", "flow", "real", "all", "login"].includes(mode)) {
  console.log("쓰는 법: node tools/selftest.mjs [check | flow | real | all]");
  process.exit(2);
}

let fails = 0;
let warns = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const warn = (m) => (warns++, console.log(`  ⚠️  ${m}`));
const bad = (m) => (fails++, console.log(`  ❌ ${m}`));
const info = (m) => console.log(`     ${m}`);
const section = (m) => console.log(`\n■ ${m}`);

// .env 읽기 (봇과 같은 규칙: 이미 있는 환경변수가 우선)
const envFile = path.join(BOT_DIR, ".env");
const fileEnv = fs.existsSync(envFile) ? util.parseEnv(fs.readFileSync(envFile, "utf8")) : null;
const cfg = (k, d = "") => process.env[k] ?? fileEnv?.[k] ?? d;
const expandHome = (p) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

function findClaude() {
  const bin = cfg("CLAUDE_BIN", "claude");
  if (bin.includes("/") || bin.includes("\\")) return fs.existsSync(expandHome(bin)) ? expandHome(bin) : null;
  const dirs = [...(process.env.PATH || "").split(path.delimiter).filter(Boolean), path.join(os.homedir(), ".local", "bin")];
  const isFile = (f) => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  const find = (exts) => {
    for (const d of dirs) for (const e of exts) if (isFile(path.join(d, bin + e))) return path.join(d, bin + e);
    return null;
  };
  if (!IS_WIN || path.extname(bin)) return find([""]);
  // 봇과 같은 순서: 실행 파일(.exe)을 먼저 찾고, npm이 만든 배치 파일뿐이면 그 옆의 진짜 실행 파일을 쓴다
  const exe = find([".exe", ".com"]);
  if (exe) return exe;
  const batch = find([".cmd", ".bat"]);
  if (!batch) return null;
  const real = path.join(path.dirname(batch), "node_modules", "@anthropic-ai", "claude-code", "bin", `${bin}.exe`);
  return isFile(real) ? real : batch;
}

// Claude를 봇이 실행할 때와 같은 환경으로 실행한다 (.env에 넣은 CLAUDE_CODE_OAUTH_TOKEN 같은 로그인 정보 포함, 봇의 비밀값은 뺌)
const claudeEnv = () => childEnv({ ...(fileEnv || {}), ...process.env }, { forClaude: true });

/**
 * Claude에 로그인돼 있는지 물어본다: { loggedIn, how(요금제나 로그인 방식) }
 * Claude Code가 없거나 답을 읽지 못해 알 수 없으면 null.
 */
function claudeLogin(claude = findClaude()) {
  if (!claude) return null;
  const a = spawnSync(claude, ["auth", "status"], { encoding: "utf8", windowsHide: true, timeout: 30_000, env: claudeEnv() });
  try {
    const s = JSON.parse(a.stdout);
    return { loggedIn: Boolean(s.loggedIn), how: s.subscriptionType || s.authMethod || "확인됨" };
  } catch {
    return null;
  }
}

// 설치 도우미(linux-setup.sh, windows-setup.ps1)가 쓰는 내부 명령. 아무것도 적지 않고 종료 값으로만 알려준다.
//   0: 로그인됨 · 1: 로그인 안 됨 · 2: 알 수 없음 (Claude Code가 없거나 답을 읽지 못함)
if (mode === "login") {
  const s = claudeLogin();
  process.exit(s === null ? 2 : s.loggedIn ? 0 : 1);
}

async function discord(pathname, token) {
  const res = await fetch(`https://discord.com/api/v10${pathname}`, {
    headers: { Authorization: `Bot ${token}`, "User-Agent": "DiscordBot (selftest, 1.0)" },
    signal: AbortSignal.timeout(10_000),
  });
  return { status: res.status, body: res.ok ? await res.json() : null };
}

// ── 1. 설정 점검 ─────────────────────────────────────
async function check() {
  section("1. 설정 점검 (무료)");

  if (!fileEnv) bad(".env가 없습니다. 봇 폴더에서 npm run setup 을 하세요.");
  else ok(".env 있음");

  const token = cfg("DISCORD_BOT_TOKEN");
  const users = cfg("ALLOWED_USER_IDS");
  if (!token) bad("DISCORD_BOT_TOKEN이 비어 있습니다.");
  else if (token.split(".").length !== 3) bad("DISCORD_BOT_TOKEN이 토큰 모양(점으로 나뉜 세 부분)이 아닙니다. 붙여넣을 때 앞뒤가 잘렸거나 두 번 들어갔을 수 있어요.");
  if (!users || !users.split(",").every((u) => /^\d{15,22}$/.test(u.trim()))) bad("ALLOWED_USER_IDS가 비었거나 숫자 ID가 아닙니다.");
  else ok(`허용 사용자 ${users.split(",").length}명`);

  if (token && token.split(".").length === 3) {
    try {
      const me = await discord("/users/@me", token);
      if (me.status === 401) bad("디스코드가 토큰을 거부했습니다. 개발자 포털에서 Reset Token으로 새로 받아 .env에 넣으세요.");
      else if (!me.body) warn(`디스코드 응답 ${me.status} (잠시 뒤 다시 해 보세요)`);
      else {
        ok(`디스코드 토큰 정상 (봇 이름: ${me.body.username})`);
        const app = await discord("/applications/@me", token);
        const flags = BigInt(app.body?.flags ?? 0);
        if (!app.body) warn("앱 정보를 읽지 못해 Message Content Intent를 확인하지 못했습니다.");
        else if (flags & ((1n << 18n) | (1n << 19n))) ok("Message Content Intent 켜짐");
        else bad("Message Content Intent가 꺼져 있습니다. 개발자 포털 → Bot에서 켜세요. 꺼져 있으면 봇이 시작하자마자 종료됩니다.");
        const guilds = await discord("/users/@me/guilds", token);
        const list = guilds.body || [];
        if (!list.length) {
          warn("봇이 들어가 있는 서버가 없습니다. 서버에 초대해야 봇에게 DM도 보낼 수 있어요.");
          // 초대 주소에는 봇의 번호만 들어간다 (토큰은 들어가지 않는다)
          if (app.body?.id) info(`아래 주소를 브라우저에서 열어 내 서버에 초대하세요:\n     ${inviteUrl(app.body.id, { personas: /^(1|true|yes|on)$/i.test(cfg("PERSONAS")) })}`);
        } else ok(`서버 ${list.length}곳에 들어가 있음`);
        // 상태·도움말·검토 결과는 색 띠가 있는 카드(임베드)로 올린다. 권한이 없으면 같은 내용을 글자로 올린다.
        for (const g of list) {
          const p = BigInt(g.permissions ?? 0);
          if (p & ((1n << 3n) | (1n << 14n))) ok(`카드 표시: '${g.name}' 서버에서 링크 첨부 권한 있음`);
          else warn(`카드 표시: '${g.name}' 서버에 링크 첨부(Embed Links) 권한이 없어 카드 대신 글자로만 올라옵니다 (서버 설정 → 역할 → 봇 역할 → 링크 첨부).`);
        }
        if (/^(1|true|yes|on)$/i.test(cfg("PERSONAS"))) {
          for (const g of list) {
            const p = BigInt(g.permissions ?? 0);
            if (p & ((1n << 3n) | (1n << 29n))) ok(`역할별 이름: '${g.name}' 서버에서 웹후크 관리 권한 있음`);
            else warn(`역할별 이름: '${g.name}' 서버에 웹후크 관리 권한이 없어 봇 이름으로 올라옵니다 (서버 설정 → 역할 → 봇 역할 → 웹후크 관리).`);
          }
        }
      }
    } catch (e) {
      warn(`디스코드에 연결하지 못했습니다 (${e.name}). 인터넷 연결을 확인하세요.`);
    }
  }

  const backend = (cfg("AGENT_BACKEND", "claude").trim().toLowerCase() || "claude") === "local" ? "local" : "claude";
  if (backend === "local") {
    const model = cfg("LOCAL_MODEL", "qwen4") || "qwen4";
    let base = "";
    try {
      base = normalizeBaseUrl(cfg("LOCAL_BASE_URL", "http://127.0.0.1:8080/v1"));
    } catch (e) {
      bad(`LOCAL_BASE_URL(${cfg("LOCAL_BASE_URL")})를 쓸 수 없습니다: ${e.message}`);
    }
    if (base) {
      info(`에이전트 백엔드: local (${base}, 모델 ${model})`);
      try {
        const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) bad(`로컬 모델 서버(${base})가 ${res.status}로 답했습니다. Basalt 서버 상태를 확인하세요.`);
        else {
          const body = await res.json().catch(() => null);
          const ids = (body?.data || body?.models || []).map((m) => m.id).filter(Boolean);
          if (ids.length && !ids.includes(model)) warn(`로컬 모델 서버에 '${model}'이(가) 없습니다 (있는 모델: ${ids.join(", ")}). LOCAL_MODEL을 확인하세요.`);
          else ok(`로컬 모델 서버 연결됨 (${base}${ids.length ? `, 모델 ${ids.join(", ")}` : ""})`);
          const meta = (body?.data || body?.models || []).find((m) => m.id === model);
          const nCtx = Number(meta?.context_length || meta?.meta?.n_ctx || 0);
          const configured = Number(cfg("LOCAL_CONTEXT_WINDOW", "262144")) || 0;
          if (nCtx && configured > nCtx) warn(`LOCAL_CONTEXT_WINDOW(${configured})가 모델 서버의 컨텍스트(${nCtx})보다 큽니다. LOCAL_CONTEXT_WINDOW=${nCtx}로 맞추세요.`);
        }
      } catch (e) {
        bad(`로컬 모델 서버(${base})에 연결하지 못했습니다: ${e.message}. Basalt 서버가 켜져 있는지 확인하세요.`);
      }
    }
  } else {
    const claude = findClaude();
    if (!claude) bad(`Claude Code(${cfg("CLAUDE_BIN", "claude")})를 찾을 수 없습니다.`);
    else {
      const v = spawnSync(claude, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 30_000, env: claudeEnv() });
      if (v.status !== 0) bad(`Claude Code를 실행하지 못했습니다: ${claude}${/\.(cmd|bat)$/i.test(claude) ? " (배치 파일은 봇이 실행할 수 없습니다. 공식 설치 프로그램으로 설치하세요)" : ""}`);
      else ok(`Claude Code ${v.stdout.trim()}`);
      const s = claudeLogin(claude);
      if (!s) warn("Claude 로그인 상태를 읽지 못했습니다.");
      else if (s.loggedIn) ok(`Claude 로그인됨 (${s.how})`);
      else bad("Claude에 로그인돼 있지 않습니다. claude auth login 을 하세요.");
    }
  }

  const ws = path.resolve(expandHome(cfg("WORKING_DIR", "~/claude-workspace")));
  if (!fs.existsSync(ws)) bad(`작업 폴더가 없습니다: ${ws}`);
  else {
    ok(`작업 폴더: ${ws}`);
    if (path.resolve(ws) === path.resolve(BOT_DIR)) bad("작업 폴더가 봇 폴더와 같습니다. 다른 폴더로 두세요.");
    try {
      execFileSync("git", ["-C", ws, "rev-parse", "--git-dir"], { stdio: "ignore" });
      const dirty = execFileSync("git", ["-C", ws, "status", "--porcelain"], { encoding: "utf8" }).trim();
      const n = dirty ? dirty.split("\n").length : 0;
      if (n) warn(`작업 폴더에 커밋하지 않은 변경이 ${n}개 있습니다. 리뷰어는 이것까지 함께 봅니다. !검토 전에 커밋하면 검토가 정확해져요.`);
      else ok("작업 폴더가 git 저장소이고 커밋 안 된 변경 없음");
    } catch {
      warn("작업 폴더가 git 저장소가 아닙니다. 리뷰어의 변경 확인과 반박·되돌아감 감지가 동작하지 않아요 (git init 하세요).");
    }
  }

  const tools = cfg("ALLOWED_TOOLS", "Read,Edit,Write,Glob,Grep");
  info(`오너가 쓸 수 있는 도구: ${tools}`);
  if (!/Bash/.test(tools)) info("셸 명령은 허용되지 않아 '테스트 돌려줘' 같은 일은 못 합니다.");
  info(`검토: ${cfg("REVIEW_MODE", "command")} · 중재자: ${cfg("ARBITER_MODE", "on")} · 중재 조건: ${cfg("ARBITER_WHEN", "no_progress,rebuttal,loop")} · 역할별 이름: ${cfg("PERSONAS", "false")}`);
  if (cfg("ARBITER_MODE", "on") === "off") warn("중재자가 꺼져 있습니다 (ARBITER_MODE=off). 의견이 갈리면 지적이 남은 채로 멈춥니다.");
}

// ── 2. 흐름 시험 (가짜 Claude) ───────────────────────
function flow() {
  section("2. 흐름 시험 (무료, 가짜 Claude로 오너→리뷰어→중재자의 모든 경우)");
  info("처음 한 번은 가짜 Claude 실행 파일을 만드느라 조금 걸립니다.");
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=spec", path.join(BOT_DIR, "test", "review-flow.test.js")], {
    cwd: BOT_DIR,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  const lines = (r.stdout || "").split(/\r?\n/);
  for (const l of lines) {
    const m = l.match(/^\s*([✔✖﹣-]) (.+?) \(\d/);
    if (!m) continue;
    if (m[1] === "✔") ok(m[2]);
    else if (m[1] === "✖") bad(m[2]);
  }
  const skipped = lines.find((l) => /# SKIP/.test(l));
  if (skipped) warn(`건너뜀: ${skipped.replace(/.*# SKIP\s*/, "")}`);
  if (r.status !== 0 && !lines.some((l) => /✖/.test(l))) bad(`흐름 시험을 돌리지 못했습니다:\n${(r.stderr || r.stdout).slice(-800)}`);
}

// ── 3. 실제 Claude 시험 ─────────────────────────────
async function real() {
  const localMode = (cfg("AGENT_BACKEND", "claude").trim().toLowerCase() || "claude") === "local";
  section(localMode ? "3. 실제 로컬 모델 시험 (로컬 GPU·모델 사용)" : "3. 실제 Claude 시험 (Claude 사용량이 듭니다)");
  info("임시 폴더에서 돌립니다. 내 작업 폴더와 디스코드는 건드리지 않아요. 몇 분 걸릴 수 있습니다.");
  if (!fileEnv) return bad(".env가 없어 건너뜁니다.");
  if (!localMode && !findClaude()) return bad("Claude Code를 찾을 수 없어 건너뜁니다.");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-selftest-"));
  const ws = path.join(tmp, "ws");
  fs.mkdirSync(ws);
  const git = (...a) => execFileSync("git", a, { cwd: ws, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "selftest@example.com");
  git("config", "user.name", "selftest");
  fs.writeFileSync(path.join(ws, "calc.js"), "// 두 수를 더한다\nexport function add(a, b) {\n  return a - b;\n}\n");
  fs.writeFileSync(
    path.join(ws, "calc.test.js"),
    'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./calc.js";\ntest("add", () => assert.equal(add(2, 3), 5));\n',
  );
  fs.writeFileSync(path.join(ws, "package.json"), '{ "type": "module", "scripts": { "test": "node --test" } }\n');
  git("add", "-A");
  git("commit", "-q", "-m", "init");

  // 내 .env 설정(모델, 도구, 검토 방식 등)을 그대로 쓰되, 폴더만 임시로 바꾼다
  Object.assign(process.env, { WORKING_DIR: ws, STATE_DIR: path.join(tmp, "state"), PROGRESS_REPORT_SEC: "0", PROGRESS: "false", APPROVALS: "false" });
  // 시험 중에는 코드 잠금과 원격 기기 관리를 쓰지 않는다 (내 .env는 그대로).
  // 값을 지우기만 하면 봇이 .env에서 다시 읽어 오므로, 빈 값·끔으로 적어 둔다.
  process.env.TOTP_SECRET = "";
  process.env.REMOTE = "off";
  let bot;
  try {
    process.chdir(BOT_DIR);
    bot = await import(new URL("../bot.js", import.meta.url));
  } catch (e) {
    return bad(`봇을 불러오지 못했습니다: ${e.message}`);
  }

  let n = 0;
  const send = async (text) => {
    const posts = [];
    const push = (who) => async (t) => void posts.push({ who, t: String(t) });
    await bot.handleMessage({
      text,
      channelId: `selftest-${++n}`,
      authorId: cfg("ALLOWED_USER_IDS").split(",")[0].trim(),
      attachments: [],
      reply: push("bot"),
      send: push("bot"),
      typing: () => () => {},
      sendAs: async (who, t) => (posts.push({ who, t: String(t) }), true),
    });
    return { posts, all: posts.map((p) => p.t).join("\n") };
  };
  const failed = (t) => /❌ 실행 실패|❌ 로컬 모델|로컬 모델 서버에 연결하지 못했|봇 내부 오류|ENOENT|Not logged in|run \/login|봇이 잠겨 있어요/i.test(t);

  // (1) 오너 단독
  info("(1/4) 오너에게 질문하기…");
  const a = await send("calc.js의 add 함수가 무엇을 하는지 한 문장으로 설명해줘. 파일은 고치지 마.");
  if (!a.all.trim() || failed(a.all)) bad(`오너가 답하지 못했습니다:\n${a.all.slice(0, 500)}`);
  else ok("오너가 답했습니다");

  // (2) 오너 + 리뷰어
  info("(2/4) !검토 로 오너가 고치고 리뷰어가 검토하기…");
  const b = await send("!검토 calc.js의 add가 빼기를 하고 있어. 덧셈으로 고쳐줘. 다른 파일은 건드리지 마.");
  const fixed = /return a \+ b/.test(fs.readFileSync(path.join(ws, "calc.js"), "utf8"));
  if (!/오너 작업 결과/.test(b.all)) bad("오너 작업 결과가 올라오지 않았습니다.");
  else if (!/리뷰어 (검토|답변)/.test(b.all)) bad("리뷰어 검토가 올라오지 않았습니다.");
  else {
    ok(`오너가 작업하고 리뷰어가 검토했습니다${fixed ? " (add가 덧셈으로 고쳐짐)" : ""}`);
    const end = b.all.split("\n").filter((l) => /작업 완료|작업 미완료|확인 안 됨/.test(l)).pop();
    if (end) info(`결과: ${end.replace(/\*\*/g, "")}`);
    if (/⚖️ 중재 · /.test(b.all)) ok("이번에는 중재자까지 나왔습니다");
    if (!fixed) warn("add가 덧셈으로 바뀌지 않았습니다. 위 결과를 확인하세요.");
    if (/^(1|true|yes|on)$/i.test(cfg("PERSONAS"))) {
      const whos = new Set(b.posts.map((p) => p.who));
      if (whos.has("owner") && whos.has("reviewer")) ok("역할별 이름으로 나눠 올림 (오너/리뷰어)");
      else warn("역할별 이름으로 나눠 올라오지 않았습니다.");
    }
  }

  // (3) 중재자: 일부러 범위 밖 지적으로 의견이 갈린 상황을 만들어 실제 중재자에게 판정을 맡긴다
  info("(3/4) 중재자에게 판정 맡기기 (리뷰어가 범위 밖 지적을 고집한 상황)…");
  if (!fixed) {
    fs.writeFileSync(path.join(ws, "calc.js"), "// 두 수를 더한다\nexport function add(a, b) {\n  return a + b;\n}\n");
  }
  const posts = [];
  const post = async (t, who) => void posts.push({ who, t: String(t) });
  let code;
  try {
    code = await bot.arbitrate(
      `selftest-${++n}`,
      "calc.js의 add가 빼기를 하고 있어. 덧셈으로 고쳐줘. 다른 파일은 건드리지 마.",
      "add를 a + b로 고쳤습니다. 요청대로 다른 파일은 건드리지 않았습니다.",
      "add는 고쳐졌지만, 모든 함수에 JSDoc 주석과 입력 타입 검사를 추가하고 README.md도 새로 만들어야 합니다.\nVERDICT: CHANGES_REQUESTED",
      "리뷰어가 반박에 답했지만 오너가 다시 받아들이지 않음 (파일 변경 없음)",
      post,
      { resume: false, model: cfg("MODEL") || undefined },
    );
  } catch (e) {
    bad(`중재자를 실행하지 못했습니다: ${e.message}`);
  }
  // 중재자의 글은 "⚖️ 중재 · 오너 작업 확정" 같은 제목으로 올라온다 (오너 작업 확정 · 수정 지시 · 사람이 결정 · 판정 없음 · 중재 실패)
  const said = posts.map((p) => p.t).join("\n");
  const ruling = said.match(/⚖️ 중재 · ([^*\n]+)/)?.[1]?.trim();
  if (code) {
    if (!ruling || /판정 없음|중재 실패/.test(ruling)) bad(`중재자가 판정을 내리지 못했습니다:\n${said.slice(0, 600)}`);
    else {
      ok(`중재자가 판정했습니다: ${ruling}`);
      if (code === "accepted") info("예상대로 범위 밖 지적을 기각하고 오너의 작업을 확정했어요.");
      else warn(`예상은 '오너 작업 확정'(범위 밖 지적 기각)이었지만 '${ruling}'이 나왔습니다. 판정 내용을 확인해 보세요.`);
      if (/^(1|true|yes|on)$/i.test(cfg("PERSONAS")) && posts.some((p) => p.who === "arbiter")) ok("중재자 이름으로 올림");
      info(`결과: ${bot.outcomeLine(code).replace(/\*\*/g, "")}`);
    }
  }

  // (4) 테스트 실행 권한
  info("(4/4) 오너가 테스트를 실행할 수 있는지…");
  const d = await send("node --test 로 테스트를 실행하고 통과·실패 개수만 알려줘. 파일은 고치지 마.");
  if (/(통과|pass)\D{0,10}\d|\d+\s*개?\s*(통과|pass)/i.test(d.all) && !/허용|거부|막혔|denied|not allowed/i.test(d.all)) ok("오너가 테스트를 실행했습니다");
  else warn("오너가 테스트를 실행하지 못했거나 결과를 알 수 없습니다. ALLOWED_TOOLS에 Bash(node --test *)가 있는지 확인하세요.");
  info(d.all.split("\n").slice(0, 4).join(" / ").slice(0, 300));

  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

console.log(`봇 폴더: ${BOT_DIR}`);
if (mode === "check" || mode === "all") await check();
if (mode === "flow" || mode === "all") flow();
if (mode === "real" || mode === "all") await real();

console.log("\n────────────────────────────");
if (fails) console.log(`❌ 문제 ${fails}개${warns ? `, 확인할 것 ${warns}개` : ""} — 위의 ❌ 항목을 고친 뒤 다시 돌려 보세요.`);
else if (warns) console.log(`⚠️  큰 문제는 없고, 확인할 것 ${warns}개가 있습니다.`);
else console.log("✅ 모두 정상입니다.");
process.exit(fails ? 1 : 0);
