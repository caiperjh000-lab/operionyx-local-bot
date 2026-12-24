// 실제 Claude Code의 스트림 출력(stream-json 줄)을 공개 저장소에 둘 수 있게 정리하고, 남은 개인 정보를 찾는다 (OPX 0-2b).
// 남기는 것: 줄의 모양(칸 이름과 자료형), 종류를 나타내는 값(type · subtype · is_error · 알려진 도구 이름 · 권한 모드 · 모델 이름),
//            숫자(토큰 수 · 금액 · 턴 수 · 걸린 시간), 그리고 Claude Code 자신이 내는 정해진 오류 문구(KEEP_MESSAGES에 적은 꼴만).
// 바꾸는 것: 글은 <글 N자>, 작업 폴더 경로는 <WORK>/…, 홈 경로는 <HOME>/…, 그 밖의 절대 경로는 <PATH>,
//            대화 번호는 <SESSION-n>, 응답 번호는 <MSG-n>, 그 밖의 번호(uuid · 요청 번호 · 도구 호출 번호)는 <ID-n>,
//            목록(tools · mcp_servers · plugins · slash_commands · skills · agents)은 ["<목록 N개>"],
//            구독 한도 줄(rate_limit_event)의 값은 모두 자료형 자리 표시(<number> · <string> · <boolean>).
// 이미 정리한 것을 다시 정리해도 그대로다 (자리 표시는 건드리지 않는다).
//
// 쓰는 법: node tools/sanitize-stream.mjs <원본.jsonl> [--work 작업 폴더]   → 정리한 줄을 표준 출력으로
//          node tools/sanitize-stream.mjs --check <정리한.jsonl>               → 개인 정보 · 한도 값이 남았으면 적고 끝난 값 1
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 알려진 도구 이름 (이것만 그대로 둔다. MCP 도구 등 그 밖의 이름은 서버 이름이 드러날 수 있어 <도구>로)
export const KNOWN_TOOLS = new Set([
  "Agent", "AskUserQuestion", "Bash", "BashOutput", "Edit", "ExitPlanMode", "Glob", "Grep", "KillShell", "MultiEdit",
  "NotebookEdit", "Read", "Skill", "SlashCommand", "Task", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TodoWrite",
  "WebFetch", "WebSearch", "Write",
]);
// 값을 그대로 두는 칸 (종류를 나타내는 낱말)
const WORD_KEYS = new Set(["type", "subtype", "role", "model", "permissionMode", "stop_reason", "service_tier", "apiKeySource", "output_style", "claude_code_version", "behavior", "status"]);
const TOOL_KEYS = new Set(["name", "tool_name"]);
const PATH_KEYS = new Set(["cwd", "file_path", "path", "notebook_path"]);
const LIST_KEYS = new Set(["tools", "mcp_servers", "plugins", "slash_commands", "skills", "agents"]);
const ID_KEYS = new Set(["uuid", "parent_uuid", "request_id", "tool_use_id", "parent_tool_use_id", "id", "agent_id"]);
// Claude Code 자신이 내는 정해진 문구. 이 꼴과 똑같은 글만 원문으로 남긴다 (경로 · 대화 번호는 먼저 자리 표시로 바꾼다).
// 새 문구는 실제 샘플을 사용자에게 보여 드리고 답을 받은 뒤에만 더한다.
export const KEEP_MESSAGES = [
  /^No conversation found with session ID: <SESSION-\d+>$/,
  /^Invalid API key · Please run \/login$/,
  /^Not logged in · Please run \/login$/,
  /^error: unknown option '--[A-Za-z0-9-]+'$/,
];
// 이 도구가 만드는 자리 표시만 자리 표시로 본다 (글에 우연히 <…> 꼴이 있어도 그대로 두지 않게)
const PLACEHOLDER = /^<(글 \d+자|이름 \d+자|JSON 아닌 줄 \d+자|목록 \d+개|(SESSION|MSG|ID|칸)-\d+|PATH|도구|모델|number|string|boolean)>$/;
const SEGMENT = /^([\w.-]{1,60}|<이름 \d+자>)$/; // 경로 자리 표시 뒤에 남겨도 되는 이름 한 칸
const isPlaceholder = (s) => PLACEHOLDER.test(s) || (/^<(WORK|HOME)>(\/|$)/.test(s) && s.split("/").slice(1).every((x) => SEGMENT.test(x)));
const KEY = /^[A-Za-z_][\w-]{0,60}$/; // 그대로 두는 칸 이름 (그 밖의 칸 이름은 <칸-n>)
// Claude API가 붙이는 번호 모양 (toolu_… 등). 칸 이름 자리에 와도 번호로 보고 자리 표시로 바꾼다
const API_ID = /^(toolu|srvtoolu|msg|req|call)_[A-Za-z0-9]{8,}$/;
const API_ID_IN_TEXT = /\b(toolu|srvtoolu|msg|req|call)_[A-Za-z0-9]{8,}/;

/** 정리하는 데 쓰는 상태: 번호를 같은 자리 표시로 바꾸기 위해 실행 하나(또는 이어지는 실행들) 동안 함께 쓴다. */
export function newContext({ work = "", home = os.homedir() } = {}) {
  return { work, home, maps: { SESSION: new Map(), MSG: new Map(), ID: new Map() } };
}

function mark(ctx, kind, value) {
  if (isPlaceholder(value)) return value;
  const m = ctx.maps[kind];
  if (!m.has(value)) m.set(value, `<${kind}-${m.size + 1}>`);
  return m.get(value);
}

const slash = (p) => p.replace(/\\/g, "/");
function under(p, root) {
  if (!root) return null;
  const a = slash(p), r = slash(root).replace(/\/+$/, "");
  const same = process.platform === "win32" || /^[A-Za-z]:\//.test(r) ? a.toLowerCase().startsWith(r.toLowerCase()) : a.startsWith(r);
  if (!same) return null;
  const rest = a.slice(r.length);
  return rest === "" || rest.startsWith("/") ? rest : null;
}
const looksAbsolute = (s) => /^([A-Za-z]:[\\/]|\/|\\\\)/.test(s);

/** 경로를 자리 표시로: 작업 폴더 아래는 <WORK>/…, 홈 아래는 <HOME>/…, 그 밖의 절대 경로는 <PATH>, 상대 경로는 글로 본다 */
function cleanPath(ctx, s) {
  if (isPlaceholder(s)) return s;
  const w = under(s, ctx.work);
  if (w !== null) return `<WORK>${w.replace(/[^/]+/g, (seg) => (/^[\w.-]{1,60}$/.test(seg) ? seg : `<이름 ${[...seg].length}자>`))}`;
  const h = under(s, ctx.home);
  if (h !== null) return `<HOME>${h.replace(/[^/]+/g, (seg) => `<이름 ${[...seg].length}자>`)}`;
  return looksAbsolute(s) ? "<PATH>" : `<글 ${[...s].length}자>`;
}

/** 글 안의 경로와 대화 번호를 자리 표시로 바꾼 뒤, 정해진 문구와 같으면 그것을, 아니면 <글 N자>를 돌려준다 */
function cleanText(ctx, s) {
  if (isPlaceholder(s)) return s;
  let t = s;
  for (const [id, ph] of ctx.maps.SESSION) t = t.split(id).join(ph);
  t = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => mark(ctx, "SESSION", id));
  if (KEEP_MESSAGES.some((re) => re.test(t))) return t;
  return `<글 ${[...s].length}자>`;
}

function typeHolder(v) {
  if (v === null) return null;
  if (Array.isArray(v)) return v.map(typeHolder);
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x], i) => [(KEY.test(k) && !API_ID.test(k)) || isPlaceholder(k) ? k : `<칸-${i + 1}>`, typeHolder(x)]));
  if (typeof v === "string" && isPlaceholder(v)) return v;
  return `<${typeof v}>`;
}

function clean(ctx, v, key, parent) {
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (Array.isArray(v)) {
    if (LIST_KEYS.has(key)) return v.length === 1 && typeof v[0] === "string" && isPlaceholder(v[0]) ? v : [`<목록 ${v.length}개>`];
    return v.map((x) => clean(ctx, x, key, parent));
  }
  if (typeof v === "object") {
    const out = {};
    for (const [i, [k, x]] of Object.entries(v).entries()) {
      if (API_ID.test(k)) out[mark(ctx, "ID", k)] = clean(ctx, x, "", v); // 번호가 칸 이름인 경우 (wire_tool_inputs 등, modelUsage 칸보다 먼저)
      else if (key === "modelUsage") out[cleanModelKey(k)] = clean(ctx, x, "", v);
      else out[KEY.test(k) || isPlaceholder(k) ? k : `<칸-${i + 1}>`] = clean(ctx, x, k, v);
    }
    return out;
  }
  const s = String(v);
  if (WORD_KEYS.has(key)) return /^[A-Za-z0-9_.:\-[\]]{1,60}$/.test(s) ? s : `<글 ${[...s].length}자>`;
  if (TOOL_KEYS.has(key)) return KNOWN_TOOLS.has(s) || isPlaceholder(s) ? s : "<도구>";
  if (key === "session_id") return mark(ctx, "SESSION", s);
  if (key === "id" && parent?.type === "message") return mark(ctx, "MSG", s);
  if (ID_KEYS.has(key)) return mark(ctx, "ID", s);
  // 경로 칸이거나, 빈칸 없이 절대 경로 하나뿐인 글이면 경로로 본다 (경로로 시작하는 문장은 글로 본다)
  if (PATH_KEYS.has(key) || (looksAbsolute(s) && !/\s/.test(s))) return cleanPath(ctx, s);
  return cleanText(ctx, s);
}
const cleanModelKey = (k) => (/^[A-Za-z0-9_.:\-[\]]{1,60}$/.test(k) ? k : "<모델>");

/** 이벤트 하나를 정리한다. ctx를 여러 줄에 함께 쓰면 같은 번호는 같은 자리 표시가 된다. */
export function sanitizeEvent(ev, ctx = newContext()) {
  if (ev && typeof ev === "object" && ev.type === "rate_limit_event") {
    const out = {};
    for (const [i, [k, x]] of Object.entries(ev).entries()) {
      if (k === "type") out[k] = x;
      else if (k === "session_id") out[k] = mark(ctx, "SESSION", String(x));
      else if (k === "uuid") out[k] = mark(ctx, "ID", String(x));
      else out[(KEY.test(k) && !API_ID.test(k)) || isPlaceholder(k) ? k : `<칸-${i + 1}>`] = typeHolder(x);
    }
    return out;
  }
  return clean(ctx, ev, "", null);
}

/** 여러 줄(JSONL)을 한꺼번에 정리한다. JSON이 아닌 줄은 <JSON 아닌 줄 N자>로 남긴다. */
export function sanitizeLines(text, opts = {}) {
  const ctx = opts.ctx || newContext(opts);
  const out = String(text)
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      let ev;
      try {
        ev = JSON.parse(l);
      } catch {
        return isPlaceholder(l.trim()) ? l.trim() : `<JSON 아닌 줄 ${[...l].length}자>`;
      }
      return JSON.stringify(sanitizeEvent(ev, ctx));
    });
  return out.length ? out.join("\n") + "\n" : ""; // 빈 출력은 빈 채로
}

/** 오류 출력(사람이 읽는 글)을 정리한다: 정해진 문구와 같은 줄만 남기고 나머지는 <글 N자> */
export function sanitizeStderr(text, opts = {}) {
  const ctx = opts.ctx || newContext(opts);
  return String(text).split(/\r?\n/).filter((l) => l.trim()).map((l) => cleanText(ctx, l.trim())).join("\n") + "\n";
}

/** 글에 남은 개인 정보를 찾는다. 찾은 것마다 한 줄씩 (무엇이 남았는지만 적고 그 값은 적지 않는다). */
export function privacyProblems(text, { user = os.userInfo().username, home = os.homedir(), email = "" } = {}) {
  const t = String(text);
  const low = t.toLowerCase();
  const out = [];
  if (user && user.length >= 3 && low.includes(user.toLowerCase())) out.push("이 PC의 사용자 이름이 들어 있음");
  if (home) {
    const forms = [home, slash(home), home.replace(/\\/g, "\\\\")];
    if (forms.some((f) => low.includes(f.toLowerCase()))) out.push("이 PC의 홈 경로가 들어 있음");
  }
  if (email && low.includes(email.toLowerCase())) out.push("주어진 이메일 주소가 들어 있음");
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)) out.push("이메일 모양의 글이 들어 있음");
  if (/sk-ant-[A-Za-z0-9_-]{8,}/.test(t)) out.push("API 키 모양의 글이 들어 있음");
  if (/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/.test(t)) out.push("토큰 모양의 글이 들어 있음");
  if (/[A-Za-z0-9+/_-]{40,}/.test(t)) out.push("40자 넘게 이어진 비밀값 모양의 글이 들어 있음");
  if (API_ID_IN_TEXT.test(t)) out.push("Claude API 번호 모양의 글이 들어 있음 (toolu_… 등)");
  if (/[A-Za-z]:(\\\\|\\|\/)Users(\\\\|\\|\/)[^\\/"\s<]+/i.test(t) || /\/(home|Users)\/[^/"\s<]+/.test(t)) out.push("사용자 폴더 경로가 들어 있음");
  return out;
}

/** 구독 한도 줄에 실제 값이 남아 있으면 그 칸 이름을 돌려준다 */
export function rateLimitProblems(ev) {
  if (!ev || ev.type !== "rate_limit_event") return [];
  const out = [];
  const walk = (v, at) => {
    if (v === null) return;
    if (typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
      return;
    }
    if (!(typeof v === "string" && isPlaceholder(v))) out.push(`구독 한도 줄에 실제 값이 남아 있음: ${at}`);
  };
  for (const [k, x] of Object.entries(ev)) if (k !== "type") walk(x, k);
  return out;
}

/** 정리한 샘플 파일의 글 전체를 검사한다 */
export function sampleProblems(text, who) {
  const out = privacyProblems(text, who);
  for (const l of String(text).split(/\r?\n/)) {
    try {
      out.push(...rateLimitProblems(JSON.parse(l)));
    } catch {}
  }
  return out;
}

/** 줄의 모양: 칸 이름과 자료형을 정렬한 글. 배열의 항목은 [], 모델 이름으로 된 칸은 <모델>로 묶는다. */
export function shapeOf(ev) {
  const set = new Set();
  const kind = (v) => {
    if (v === null) return "null";
    if (Array.isArray(v)) return "array";
    if (typeof v === "string") {
      const m = /^<(number|string|boolean)>$/.exec(v);
      return m ? m[1] : "string";
    }
    return typeof v;
  };
  const walk = (v, at, key) => {
    const k = kind(v);
    if (at) set.add(`${at}: ${k}`);
    if (k === "array") for (const x of v) walk(x, `${at}[]`, "");
    else if (k === "object") for (const [n, x] of Object.entries(v)) walk(x, at ? `${at}.${key === "modelUsage" ? "<모델>" : n}` : n, n);
  };
  walk(ev, "", "");
  return [...set].sort().join("\n");
}

// ── 명령줄 ──
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--check") {
    const problems = sampleProblems(fs.readFileSync(args[1], "utf8"));
    for (const p of problems) console.log(`✖ ${p}`);
    if (!problems.length) console.log("✔ 남은 개인 정보 · 한도 값 없음");
    process.exit(problems.length ? 1 : 0);
  }
  if (!args[0]) {
    console.error("쓰는 법: node tools/sanitize-stream.mjs <원본.jsonl> [--work 작업 폴더] | --check <정리한.jsonl>");
    process.exit(2);
  }
  const work = args.includes("--work") ? args[args.indexOf("--work") + 1] : "";
  process.stdout.write(sanitizeLines(fs.readFileSync(args[0], "utf8"), { work }));
}
