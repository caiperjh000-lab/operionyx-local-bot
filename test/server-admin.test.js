// 디스코드 서버 관리 명령(server-admin.js)과 다른 사용자 기본 대화(게스트) 시험.
// 진짜 디스코드에 붙지 않고, 가짜 길드·채널·멤버 객체와 가짜 로컬 모델 서버로 확인한다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { AutoModSpam, AutoModStrikes, detectAutoMod, enforceAutoMod, handleServerAdmin, parseDurationMs, renderWelcome, PERM } from "../server-admin.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "op-server-admin-"));
const ws = path.join(tmp, "ws");
const state = path.join(tmp, "state");
fs.mkdirSync(ws, { recursive: true });
fs.mkdirSync(state, { recursive: true });
fs.mkdirSync(path.join(tmp, "mem"), { recursive: true });

// ── 가짜 로컬 모델 서버 (게스트 대화가 도구 없이 이 서버로만 가는지 확인) ──
const requests = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  let body = {};
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    body = {};
  }
  if (req.method === "POST" && /\/chat\/completions$/.test(req.url || "")) {
    requests.push({ url: req.url, body });
    const users = (body.messages || []).filter((m) => m.role === "user");
    const last = String(users.at(-1)?.content ?? "");
    const answer = last.includes("광개토대왕") ? "죄송하지만 잘 모르겠어요. 확실하지 않습니다." : `게스트 응답: ${last}`;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: body.model || "qwen4",
        choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  } else {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

// 실제 .env가 있는 폴더에서 시험해도 섞이지 않게, .env.example의 항목을 지우고 시험 값을 넣는다
const NAMES = fs
  .readFileSync(new URL("../.env.example", import.meta.url), "utf8")
  .split(/\r?\n/)
  .map((l) => /^#?\s?([A-Z][A-Z0-9_]+)=/.exec(l)?.[1])
  .filter(Boolean);
for (const k of [...NAMES, "NODE_TEST_CONTEXT"]) delete process.env[k];
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  SERVER_ADMIN_USER_IDS: "1",
  AGENT_BACKEND: "local",
  LOCAL_BASE_URL: `http://127.0.0.1:${port}/v1`,
  LOCAL_MODEL: "qwen4",
  LOCAL_CONTEXT_WINDOW: "262144",
  LOCAL_MEMORY_DIR: path.join(tmp, "mem"),
  WORKING_DIR: ws,
  STATE_DIR: state,
  GUEST_CHAT: "true",
  GUEST_CHANNEL_IDS: "",
  GUEST_DAILY_LIMIT: "10",
  IGNORED_CHANNEL_IDS: "memo-ch",
  AUTO_WEB_LEARN: "false", // 시험에서 실제 인터넷 검색을 하지 않도록 (자동 웹 학습은 web-learning.test.js에서 시험)
  TOTP_SECRET: "",
  REMOTE: "false",
  SANDBOX: "false",
  REVIEW_MODE: "command",
  ARBITER_MODE: "on",
  PERSONAS: "false",
  PROGRESS: "false",
  APPROVALS: "false",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
  DAILY_RUN_LIMIT: "0",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

// ── 가짜 길드 ────────────────────────────────────────
function permObj(bits) {
  return {
    bitfield: bits,
    has(bit) {
      return (bits & bit) === bit || (bit !== PERM.ADMINISTRATOR && (bits & PERM.ADMINISTRATOR) !== 0n);
    },
  };
}

function makeGuild() {
  const everyone = { id: "g1", name: "@everyone", position: 0, managed: false };
  const botRole = { id: "r-bot", name: "봇", position: 10, managed: false };
  const highRole = { id: "r-high", name: "높음", position: 20, managed: false };
  const memberRole = { id: "r-member", name: "멤버", position: 5, managed: false, members: { size: 2 } };
  const managedRole = { id: "r-managed", name: "연동", position: 6, managed: true };
  const rolesCache = new Map([everyone, botRole, highRole, memberRole, managedRole].map((r) => [r.id, r]));
  const everyoneRole = everyone;

  const sendLog = [];
  const editLog = [];
  const slowLog = [];
  const channel = {
    id: "c1",
    name: "일반",
    type: 0,
    sent: sendLog,
    permissionOverwrites: {
      edits: editLog,
      async edit(role, opts, options) {
        editLog.push({ role, opts, reason: options?.reason });
      },
    },
    slow: slowLog,
    async send(payload) {
      sendLog.push(payload);
      return {};
    },
    async setRateLimitPerUser(seconds, reason) {
      slowLog.push({ seconds, reason });
    },
  };
  const noticeLog = [];
  const noticeEditLog = [];
  const notice = {
    id: "c2",
    name: "공지",
    type: 5,
    sent: noticeLog,
    permissionOverwrites: {
      edits: noticeEditLog,
      async edit(role, opts, options) {
        noticeEditLog.push({ role, opts, reason: options?.reason });
      },
    },
    async send(payload) {
      noticeLog.push(payload);
      return {};
    },
  };
  const target = {
    id: "u2",
    displayName: "민수",
    user: { username: "minsu", discriminator: "0" },
    permissions: permObj(0n),
    roles: {
      added: [],
      removed: [],
      async add(role, reason) {
        this.added.push({ role, reason });
      },
      async remove(role, reason) {
        this.removed.push({ role, reason });
      },
    },
    timeouts: [],
    kicks: [],
    bans: [],
    async timeout(ms, reason) {
      this.timeouts.push({ ms, reason });
    },
    async kick(reason) {
      this.kicks.push(reason);
    },
    async ban(opts) {
      this.bans.push(opts);
    },
  };
  const botMember = { id: "bot-user", roles: { highest: { position: 10 }, add: async () => {}, remove: async () => {} }, permissions: permObj(0n) };
  const membersCache = new Map([
    ["u2", target],
    ["bot-user", botMember],
  ]);
  const guild = {
    id: "g1",
    name: "테스트 서버",
    ownerId: "owner1",
    memberCount: 5,
    premiumSubscriptionCount: 2,
    premiumTier: 1,
    createdAt: new Date("2025-01-02T00:00:00Z"),
    roles: { cache: rolesCache, everyone: everyoneRole, fetch: async (id) => rolesCache.get(id) ?? null },
    channels: {
      cache: new Map([
        ["c1", channel],
        ["c2", notice],
      ]),
      fetch: async (id) => (id === "c1" ? channel : id === "c2" ? notice : null),
    },
    members: {
      cache: membersCache,
      me: botMember,
      fetch: async (id) => membersCache.get(id) ?? null,
    },
  };
  return { guild, channel, notice, target, botMember, everyone, botRole, highRole, memberRole, managedRole, sendLog, noticeLog, editLog, slowLog };
}

function makeCtx({ permissions = PERM.ADMINISTRATOR, memberId = "1", g = makeGuild() } = {}) {
  const logs = [];
  const member = { id: memberId, permissions: permObj(permissions), roles: { highest: { position: 100 } } };
  return { ...g, logs, member, authorId: memberId, channel: g.channel, audit: (line) => logs.push(line) };
}

test("parseDurationMs: 타임아웃 시간 표현과 범위", () => {
  assert.equal(parseDurationMs("10분"), 600_000);
  assert.equal(parseDurationMs("1시간"), 3_600_000);
  assert.equal(parseDurationMs("2일"), 172_800_000);
  assert.equal(parseDurationMs("30초"), 30_000);
  assert.equal(parseDurationMs("10"), 600_000, "단위 없으면 분");
  assert.equal(parseDurationMs("0분"), null);
  assert.equal(parseDurationMs("29일"), null, "28일 초과");
  assert.equal(parseDurationMs("abc"), null);
  assert.equal(parseDurationMs(""), null);
});

test("!서버: 정보와 멤버·채널·역할 목록, 서버 밖에서는 안내", async () => {
  const ctx = makeCtx();
  const info = await handleServerAdmin("!server", ctx);
  assert.match(info, /테스트 서버/);
  assert.match(info, /멤버: 5명/);
  assert.match(info, /역할: 5개/);
  assert.match(info, /부스트: 2개 \(레벨 1\)/);
  assert.match(info, /2025-01-02/);
  assert.match(await handleServerAdmin("!server members", ctx), /전체 5명[\s\S]*민수/);
  assert.match(await handleServerAdmin("!server channels", ctx), /일반.*\(c1\)/);
  assert.match(await handleServerAdmin("!server channels", ctx), /공지.*\(c2\)/);
  const roles = await handleServerAdmin("!server roles", ctx);
  assert.match(roles, /`멤버` \(r-member\) · 멤버 2명/);
  assert.match(await handleServerAdmin("!server ???", ctx), /쓰는 법/);

  // 서버 밖(DM)에서는 서버 관리 명령을 쓸 수 없다
  assert.match(await handleServerAdmin("!server", { ...ctx, guild: null }), /서버 채널에서만/);
  // 관리 명령이 아니면 null
  assert.equal(await handleServerAdmin("!status", ctx), null);
  assert.equal(await handleServerAdmin("안녕", ctx), null);
  assert.match(await handleServerAdmin("!server", { ...ctx, allowed: false }), /지정된 관리자만/);

  // 한국어 명령 정규화
  assert.equal(bot.normalizeCommand("!서버"), "!server");
  assert.equal(bot.normalizeCommand("!서버 멤버"), "!server members");
  assert.equal(bot.normalizeCommand("!채널잠금 해제 #일반"), "!channellock unlock #일반");
  assert.equal(bot.normalizeCommand("!역할 부여 <@u2> <@&r-member>"), "!role add <@u2> <@&r-member>");
  assert.equal(bot.normalizeCommand("!역할 회수 <@u2> <@&r-member>"), "!role remove <@u2> <@&r-member>");
  assert.equal(bot.normalizeCommand("!타임아웃 <@u2> 10분 도배"), "!timeout <@u2> 10분 도배");
});

test("!공지: 지정 채널·현재 채널로 보내고, 긴 글은 나눠 보내며 멘션 알림을 막는다", async () => {
  const ctx = makeCtx();
  const out = await handleServerAdmin("!announce #공지 점검 안내 <@everyone>", ctx);
  assert.match(out, /#공지 채널에 공지를 보냈어요/);
  assert.equal(ctx.noticeLog.length, 1);
  assert.equal(ctx.noticeLog[0].content, "점검 안내 <@everyone>");
  assert.deepEqual(ctx.noticeLog[0].allowedMentions, { parse: [] });

  const cur = await handleServerAdmin("!announce 지금 채널 공지", ctx);
  assert.match(cur, /#일반 채널에 공지를 보냈어요/);
  assert.equal(ctx.sendLog.at(-1).content, "지금 채널 공지");

  const long = "가".repeat(2500);
  const multi = await handleServerAdmin(`!announce #공지 ${long}`, ctx);
  assert.match(multi, /\(2개 메시지/);
  assert.equal(ctx.noticeLog.length, 3);
  assert.ok(ctx.noticeLog.slice(-2).every((m) => m.content.length <= 1900));
  assert.match(await handleServerAdmin("!announce", ctx), /쓰는 법/);
  assert.match(await handleServerAdmin("!announce #없는채널 내용", ctx), /찾을 수 없어요/);
  assert.ok(ctx.logs.some((l) => l.includes("공지 by=1")));

  const denied = makeCtx({ permissions: 0n });
  assert.match(await handleServerAdmin("!announce 내용", denied), /메시지 관리 권한/);
  assert.equal(denied.sendLog.length, 0);
});

test("!채널잠금·!슬로우: 권한 확인 후 채널 권한과 슬로우모드를 바꾼다", async () => {
  const ctx = makeCtx();
  assert.match(await handleServerAdmin("!channellock", ctx), /#일반 채널을 잠갔어요/);
  assert.equal(ctx.editLog.length, 1);
  assert.equal(ctx.editLog[0].role.id, "g1");
  assert.deepEqual(ctx.editLog[0].opts, { SendMessages: false });

  assert.match(await handleServerAdmin("!channellock unlock #일반", ctx), /#일반 채널 잠금을 풀었어요/);
  assert.equal(ctx.editLog.length, 2);
  assert.equal(ctx.editLog[1].role.id, "g1");
  assert.deepEqual(ctx.editLog[1].opts, { SendMessages: null });

  assert.match(await handleServerAdmin("!slowmode 10 #일반", ctx), /10초로 정했어요/);
  assert.equal(ctx.slowLog[0].seconds, 10);
  assert.match(await handleServerAdmin("!slowmode 0", ctx), /슬로우모드를 껐어요/);
  assert.equal(ctx.slowLog[1].seconds, 0);
  assert.match(await handleServerAdmin("!slowmode 30000", ctx), /0~21600초/);
  assert.match(await handleServerAdmin("!channellock ???", ctx), /쓰는 법/);
  assert.ok(ctx.logs.some((l) => l.includes("채널잠금 by=1")));
  assert.ok(ctx.logs.some((l) => l.includes("슬로우모드 by=1")));

  const denied = makeCtx({ permissions: PERM.MANAGE_MESSAGES });
  assert.match(await handleServerAdmin("!channellock", denied), /채널 관리 권한/);
  assert.match(await handleServerAdmin("!slowmode 5", denied), /채널 관리 권한/);
  assert.equal(denied.editLog.length, 0);
});

test("!역할: 부여·회수·목록, @everyone·관리 역할·봇 역할 순서를 확인한다", async () => {
  const ctx = makeCtx();
  const add = await handleServerAdmin("!role add <@u2> <@&r-member>", ctx);
  assert.match(add, /멤버.*역할을 줬어요/);
  assert.equal(ctx.target.roles.added.length, 1);
  assert.equal(ctx.target.roles.added[0].role.id, "r-member");
  assert.match(ctx.target.roles.added[0].reason, /역할 부여/);

  const rem = await handleServerAdmin("!role remove <@u2> <@&r-member>", ctx);
  assert.match(rem, /역할을 회수했어요/);
  assert.equal(ctx.target.roles.removed.length, 1);

  const list = await handleServerAdmin("!role list", ctx);
  assert.match(list, /@everyone|봇|멤버/);
  assert.match(await handleServerAdmin("!role add <@u2> <@&g1>", ctx), /@everyone 역할은 바꿀 수 없어요/);
  assert.match(await handleServerAdmin("!role add <@u2> <@&r-managed>", ctx), /관리하는 역할/);
  assert.match(await handleServerAdmin("!role add <@u2> <@&r-high>", ctx), /봇 역할이 대상 역할보다 위에/);
  assert.match(await handleServerAdmin("!role add <@u2> <@&nope>", ctx), /역할을 찾을 수 없어요|역할은 역할 멘션/);
  assert.match(await handleServerAdmin("!role add 민수 멤버", ctx), /멤버는 멘션/);
  assert.match(await handleServerAdmin("!role add <@u404> <@&r-member>", ctx), /멤버를 찾을 수 없어요/);
  assert.ok(ctx.logs.some((l) => l.includes("역할부여 by=1")));

  const denied = makeCtx({ permissions: PERM.MANAGE_MESSAGES });
  assert.match(await handleServerAdmin("!role add <@u2> <@&r-member>", denied), /역할 관리 권한/);
  assert.equal(denied.target.roles.added.length, 0);
});

test("!타임아웃·!킥·!밴: 사유와 권한을 확인하고, 자기 자신·서버 소유자·봇은 막는다", async () => {
  const ctx = makeCtx();
  const to = await handleServerAdmin("!timeout <@u2> 10분 반복 도배", ctx);
  assert.match(to, /10분 동안 타임아웃/);
  assert.match(to, /사유: 반복 도배/);
  assert.deepEqual(ctx.target.timeouts[0], { ms: 600_000, reason: "반복 도배" });
  assert.match(await handleServerAdmin("!timeout <@u2> 10분", ctx), /사유를 꼭/);
  assert.match(await handleServerAdmin("!timeout <@u2> 30일 사유", ctx), /1초~28일/);

  const kick = await handleServerAdmin("!kick <@u2> 규칙 위반", ctx);
  assert.match(kick, /추방했어요/);
  assert.deepEqual(ctx.target.kicks, ["규칙 위반"]);
  assert.match(await handleServerAdmin("!kick <@u2>", ctx), /사유를 꼭/);

  const ban = await handleServerAdmin("!ban <@u2> 심한 위반", ctx);
  assert.match(ban, /차단했어요/);
  assert.deepEqual(ctx.target.bans, [{ reason: "심한 위반" }]);
  assert.match(await handleServerAdmin("!ban <@u2>", ctx), /사유를 꼭/);

  const selfCtx = makeCtx({ memberId: "u2" });
  assert.match(await handleServerAdmin("!kick <@u2> 사유", selfCtx), /자기 자신/);
  const ownerTarget = makeCtx();
  ownerTarget.guild.ownerId = "u2";
  assert.match(await handleServerAdmin("!kick <@u2> 사유", ownerTarget), /서버 소유자/);
  const botTarget = makeCtx();
  assert.match(await handleServerAdmin("!kick <@bot-user> 사유", botTarget), /봇 자신/);

  const denied = makeCtx({ permissions: PERM.MANAGE_MESSAGES });
  assert.match(await handleServerAdmin("!timeout <@u2> 10분 사유", denied), /멤버 타임아웃 권한/);
  assert.match(await handleServerAdmin("!kick <@u2> 사유", denied), /멤버 추방 권한/);
  assert.match(await handleServerAdmin("!ban <@u2> 사유", denied), /멤버 차단 권한/);
  assert.equal(denied.target.kicks.length + denied.target.bans.length + denied.target.timeouts.length, 0);
  assert.ok(ctx.logs.some((l) => l.includes("타임아웃 by=1")));
  assert.ok(ctx.logs.some((l) => l.includes("킥 by=1")));
  assert.ok(ctx.logs.some((l) => l.includes("밴 by=1")));

  // 봇에 권한이 없어 디스코드가 거부하면 이해하기 쉬운 글로 바꾼다
  const failing = makeCtx();
  failing.target.kick = async () => {
    throw Object.assign(new Error("Missing Permissions"), { code: 50013 });
  };
  assert.match(await handleServerAdmin("!kick <@u2> 사유", failing), /봇에 이 작업을 할 권한이 없어요/);
  assert.ok(failing.logs.some((l) => l.includes("관리명령 실패")));
});

test("봇 handleMessage: 소유자는 서버 관리 명령을 쓰고, 게스트는 기본 대화만 한다", async () => {
  const g = makeGuild();
  const ownerMember = { id: "1", permissions: permObj(PERM.ADMINISTRATOR), roles: { highest: { position: 100 } } };
  const ownerOut = [];
  await bot.handleMessage({
    text: "!서버",
    channelId: "c1",
    authorId: "1",
    guild: g.guild,
    channel: g.channel,
    member: ownerMember,
    attachments: [],
    reply: async (t) => void ownerOut.push(String(t)),
    send: async (t) => void ownerOut.push(String(t)),
    typing: () => () => {},
  });
  assert.match(ownerOut.join("\n"), /테스트 서버/);
  assert.equal(requests.length, 0, "서버 정보 명령은 모델을 부르지 않음");

  // 학습 명령 (소유자 전용): 학습 저장소에 저장되고 바로 적용된다
  const learn = async (text) => {
    const said = [];
    await bot.handleMessage({
      text,
      channelId: "c1",
      authorId: "1",
      guild: g.guild,
      channel: g.channel,
      member: ownerMember,
      attachments: [],
      reply: async (t) => void said.push(String(t)),
      send: async (t) => void said.push(String(t)),
      typing: () => () => {},
    });
    return said.join("\n");
  };
  assert.match(await learn("!지식 추가 공개 규칙 | 욕설 금지, 서로 존중하기"), /기억했어요 \(#1\)/);
  assert.match(await learn("!학습 자료 추가 조선시대 | 조선은 1392년에 세워졌고 한양에 도읍했다."), /지식 자료로 기억했어요 \(#1, 비공개\)/);
  assert.match(await learn("!학습 자료 공개 조선시대 안내 | 조선은 1392년에 세워졌다."), /#2, 공개/);
  assert.match(await learn("!학습 자료 목록"), /조선시대/);
  assert.match(await learn("!학습 찾기 조선 1392"), /1392/);
  assert.match(await learn("배워: 고구려는 기원전 37년에 세워졌다."), /대화에서 배웠어요/);
  assert.match(await learn("!학습 복습"), /복습 후보 질문/);
  assert.match(await learn("!학습 내보내기"), /파인튜닝용 데이터셋을 내보냈어요/);
  assert.ok(fs.readdirSync(state).some((n) => /^learning-export-.*\.jsonl$/.test(n)), "내보낸 데이터셋 파일");
  assert.match(await learn("!금지어 추가 학습용욕설"), /학습 금지어에 추가했어요/);
  assert.match(await learn("!금지어 목록"), /학습용욕설/);
  assert.match(await learn("!금지어 삭제 학습용욕설"), /뺐어요/);
  assert.match(await learn("!차단도메인 추가 evil-learn.example"), /추가했어요/);
  assert.match(await learn("!차단도메인 삭제 evil-learn.example"), /뺐어요/);
  assert.match(await learn("!학습 취향 존댓말로 짧게 답하기"), /대화 취향으로 기억/);
  // 게스트(비소유자)는 학습 명령을 쓸 수 없다
  const guestTry = [];
  await bot.handleMessage({
    text: "!금지어 추가 해킹",
    channelId: "c1",
    authorId: "u2",
    guild: g.guild,
    channel: g.channel,
    member: g.target,
    attachments: [],
    reply: async (t) => void guestTry.push(String(t)),
    send: async (t) => void guestTry.push(String(t)),
    typing: () => () => {},
  });
  assert.match(guestTry.join("\n"), /소유자만/);

  // 소유자 대화에는 대화 취향이 들어가고, 질문과 무관한 FAQ는 넣지 않으며, 모르겠다고 답한 질문은 복습 후보로 모인다
  requests.length = 0;
  const ownerSaid = [];
  await bot.execute("c-learn", "광개토대왕은 몇 년도에 즉위했나?", async (t) => void ownerSaid.push(String(t)));
  assert.match(ownerSaid.join("\n"), /모르겠어요/);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0].body.messages[0].content, /욕설 금지, 서로 존중하기/, "질문과 무관한 FAQ는 넣지 않음");
  assert.match(requests[0].body.messages[0].content, /존댓말로 짧게 답하기/, "오너 프롬프트에 대화 취향");
  assert.match(await learn("!학습 복습"), /광개토대왕/);
  assert.match(await learn("!학습 복습 삭제 1"), /뺐어요/);

  // 슬래시 명령 → 텍스트 변환
  const opt = (vals) => (k) => vals[k] ?? "";
  assert.equal(bot.slashToText("서버관리", opt({}), "정보"), "!server");
  assert.equal(bot.slashToText("서버관리", opt({ 내용: "점검" }), "공지"), "!announce 점검");
  assert.equal(bot.slashToText("서버관리", opt({ 채널: "c2", 내용: "점검" }), "공지"), "!announce <#c2> 점검");
  assert.equal(bot.slashToText("서버관리", opt({ 채널: "c1", 모드: "해제" }), "채널잠금"), "!channellock unlock <#c1>");
  assert.equal(bot.slashToText("서버관리", opt({ 초: 5, 채널: "c1" }), "슬로우"), "!slowmode 5 <#c1>");
  assert.equal(bot.slashToText("서버관리", opt({ 동작: "회수", 대상: "u2", 역할: "r-member" }), "역할"), "!role remove <@u2> <@&r-member>");
  assert.equal(bot.slashToText("서버관리", opt({ 대상: "u2", 분: 10, 사유: "도배" }), "타임아웃"), "!timeout <@u2> 10분 도배");
  assert.equal(bot.slashToText("서버관리", opt({ 대상: "u2", 사유: "규칙 위반" }), "킥"), "!kick <@u2> 규칙 위반");
  assert.equal(bot.slashToText("서버관리", opt({ 대상: "u2", 사유: "규칙 위반" }), "밴"), "!ban <@u2> 규칙 위반");
});

// ── 자동 서버 관리 (자동 모더레이션 · 환영 문구) ──────────────
test("자동 모더레이션 탐지: 금지어·초대 링크·허용/차단 링크와 도배 횟수", () => {
  assert.equal(detectAutoMod("평범한 인사", { words: ["금지어"], blockInvites: true, blockLinks: true }), null);
  assert.deepEqual(detectAutoMod("여기 금지어 있습니다", { words: ["금지어"] }), { kind: "word", reason: "금지어 사용" });
  assert.equal(detectAutoMod("대소문자 ABC", { words: ["abc"] })?.kind, "word");
  assert.equal(detectAutoMod("시 발", { words: ["시발"] })?.kind, "word", "띄어쓰기 변형");
  assert.equal(detectAutoMod("f.u.c.k", { words: ["fuck"] })?.kind, "word", "기호를 섞은 변형");
  assert.equal(detectAutoMod("b1tch", { words: ["bitch"] })?.kind, "word", "숫자 바꿔치기");
  assert.equal(detectAutoMod("f*ck", { words: ["fck"] })?.kind, "word");
  assert.equal(detectAutoMod("회사 발표 자료", { words: ["시발"] }), null, "평범한 글은 걸리지 않음");
  assert.equal(detectAutoMod("같이 해요 https://discord.gg/abc123", { blockInvites: true })?.kind, "invite");
  assert.equal(detectAutoMod("https://discord.com/invite/xyz", { blockInvites: true })?.kind, "invite");
  assert.equal(detectAutoMod("자료 https://example.com/a", { blockInvites: true, blockLinks: false }), null);
  assert.equal(detectAutoMod("자료 https://evil.example/x", { blockLinks: true, allowedLinks: ["example.com"] })?.kind, "link");
  assert.equal(detectAutoMod("자료 https://docs.example.com/x", { blockLinks: true, allowedLinks: ["example.com"] }), null, "허용 도메인의 하위 도메인");
  assert.equal(detectAutoMod("https://example.org/x", { blockLinks: true, allowedLinks: ["example.com"] })?.kind, "link");
  const blockedDomains = ["pornhub.com", "bet365.com"];
  assert.equal(detectAutoMod("https://www.pornhub.com/view", { blockedDomains })?.kind, "blocked-link");
  assert.equal(detectAutoMod("https://cdn.bet365.com/x", { blockedDomains })?.kind, "blocked-link", "하위 도메인");
  assert.equal(detectAutoMod("pornhub.com 에서 봤어요", { blockedDomains })?.kind, "blocked-link", "http 없는 도메인");
  assert.equal(detectAutoMod("https://notpornhub.com/x", { blockedDomains }), null, "비슷한 이름은 통과");
  assert.equal(detectAutoMod("user@pornhub.com", { blockedDomains }), null, "이메일은 통과");
  assert.equal(detectAutoMod("https://example.com/x", { blockedDomains }), null);
  assert.equal(detectAutoMod("http://203.0.113.9/file.exe", { blockIpLinks: true })?.kind, "blocked-link", "IP 주소 링크");
  assert.equal(detectAutoMod("http://[2001:db8::1]/x", { blockIpLinks: true })?.kind, "blocked-link", "IPv6 주소 링크");
  assert.equal(detectAutoMod("http://203.0.113.9/file.exe", { blockIpLinks: false }), null);
  assert.equal(detectAutoMod("", { words: ["x"], blockInvites: true }), null);

  const spam = new AutoModSpam({ limit: 3, windowMs: 10_000 });
  assert.equal(spam.check("k", 1000), false);
  assert.equal(spam.check("k", 2000), false);
  assert.equal(spam.check("k", 3000), true, "3번째에 걸림");
  spam.reset("k");
  assert.equal(spam.check("k", 4000), false);
  assert.equal(spam.check("other", 4000), false);
  assert.equal(spam.check("other", 20_000), false, "시간 창이 지나면 처음부터");
  assert.equal(new AutoModSpam({ limit: 0 }).check("k", 1), false, "0이면 끔");

  assert.equal(renderWelcome("환영 {user} / {name} / {server}", { userId: "u2", userName: "민수", guildName: "테스트 서버" }), "환영 <@u2> / 민수 / 테스트 서버");
  assert.match(renderWelcome("", { userId: "u2", guildName: "서버" }), /<@u2>.*서버/);
});

test("자동 모더레이션 실행: 메시지 삭제·타임아웃·안내와 권한 있는 멤버 예외", async () => {
  const makeMessage = ({ content, permissions = 0n, memberId = "u2" }) => {
    const timeouts = [];
    const deleted = [];
    const sent = [];
    const target = {
      id: memberId,
      permissions: permObj(permissions),
      timeouts,
      async timeout(ms, reason) {
        timeouts.push({ ms, reason });
      },
    };
    const channel = {
      id: "c1",
      async send(payload) {
        sent.push(payload);
        return { delete: async () => void deleted.push("notice-deleted") };
      },
    };
    return {
      target,
      timeouts,
      deleted,
      sent,
      message: {
        guild: { id: "g1", ownerId: "owner1", members: { cache: new Map([[memberId, target]]), fetch: async (id) => (id === memberId ? target : null) } },
        channelId: "c1",
        channel,
        author: { id: memberId },
        member: target,
        content,
        async delete() {
          deleted.push("message");
        },
      },
    };
  };
  const makeCfg = (extra = {}) => {
    const logs = [];
    const warns = [];
    return {
      logs,
      warns,
      cfg: {
        enabled: true,
        words: ["금지어"],
        blockInvites: true,
        blockLinks: true,
        allowedLinks: ["example.com"],
        spam: new AutoModSpam({ limit: 3, windowMs: 10_000 }),
        timeoutMin: 10,
        notice: true,
        noticeMs: 1,
        log: { info: (m) => logs.push(m), warn: (m) => warns.push(m) },
        ...extra,
      },
    };
  };

  // 초대 링크: 메시지 삭제 + 10분 타임아웃 + 채널 안내 + 감사 로그
  {
    const { message, deleted, timeouts, sent, target } = makeMessage({ content: "같이 가요 https://discord.gg/abc" });
    const { cfg, logs } = makeCfg();
    assert.equal(await enforceAutoMod(message, cfg), true);
    assert.deepEqual(deleted, ["message"]);
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].ms, 600_000);
    assert.match(timeouts[0].reason, /자동 모더레이션: 디스코드 초대 링크/);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /자동 모더레이션: <@u2> 님의 메시지를 삭제했어요 \(디스코드 초대 링크\) · 10분 타임아웃/);
    assert.deepEqual(sent[0].allowedMentions, { parse: [] });
    assert.ok(logs.some((l) => l.includes("자동 모더레이션: guild=g1 channel=c1 user=u2 kind=invite")));
    assert.equal(target.id, "u2");
  }
  // 걸리지 않는 메시지: 아무것도 하지 않음
  {
    const { message, deleted, sent } = makeMessage({ content: "안녕하세요 https://example.com/doc" });
    const { cfg } = makeCfg();
    assert.equal(await enforceAutoMod(message, cfg), false);
    assert.deepEqual(deleted, []);
    assert.deepEqual(sent, []);
  }
  // '메시지 관리' 권한이 있는 멤버(관리자)는 건너뜀
  {
    const { message, deleted, timeouts } = makeMessage({ content: "https://discord.gg/abc", permissions: PERM.MANAGE_MESSAGES });
    const { cfg } = makeCfg();
    assert.equal(await enforceAutoMod(message, cfg), false);
    assert.deepEqual(deleted, []);
    assert.equal(timeouts.length, 0);
  }
  // 소유자(ownerIds)는 '메시지 관리' 권한이 있어도 예외가 아니다: 삭제하고 타임아웃을 시도한다
  {
    const { message, deleted, timeouts } = makeMessage({ content: "https://discord.gg/abc", permissions: PERM.MANAGE_MESSAGES });
    const { cfg } = makeCfg({ ownerIds: new Set(["u2"]) });
    assert.equal(await enforceAutoMod(message, cfg), true);
    assert.deepEqual(deleted, ["message"]);
    assert.equal(timeouts.length, 1, "소유자도 타임아웃 시도");
    assert.equal(timeouts[0].ms, 600_000);
  }
  // 서버 소유자라 디스코드가 타임아웃을 거부하면 삭제는 하고, 안내에 타임아웃 실패를 밝힌다
  {
    const { message, deleted, sent, timeouts } = makeMessage({ content: "https://discord.gg/abc", permissions: PERM.MANAGE_MESSAGES });
    message.member.timeout = async () => {
      throw Object.assign(new Error("Cannot timeout the guild owner"), { code: 50013 });
    };
    const { cfg, warns } = makeCfg({ ownerIds: new Set(["u2"]) });
    assert.equal(await enforceAutoMod(message, cfg), true);
    assert.deepEqual(deleted, ["message"]);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /타임아웃은 적용되지 않았어요\(서버 소유자이거나 봇 역할이 낮음\)/);
    assert.ok(warns.some((w) => w.includes("타임아웃하지 못했습니다")));
    assert.equal(timeouts.length, 0);
  }
  // 로그 채널을 정하면 그곳으로만 보내고, 타임아웃 0이면 삭제만
  {
    const { message, deleted, timeouts, sent } = makeMessage({ content: "금지어" });
    const logged = [];
    const { cfg } = makeCfg({ timeoutMin: 0, logChannelId: "log-ch", sendLog: async (text) => void logged.push(text) });
    assert.equal(await enforceAutoMod(message, cfg), true);
    assert.deepEqual(deleted, ["message"]);
    assert.equal(timeouts.length, 0);
    assert.equal(sent.length, 0);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /금지어 사용/);
    assert.doesNotMatch(logged[0], /타임아웃/);
  }
  // 도배: 같은 사람·채널에서 짧은 시간에 한도를 넘으면 걸림
  {
    const { cfg } = makeCfg({ words: [], blockInvites: false, blockLinks: false });
    const results = [];
    for (let i = 0; i < 3; i++) {
      const { message } = makeMessage({ content: `메시지 ${i}` });
      results.push(await enforceAutoMod(message, cfg));
    }
    assert.deepEqual(results, [false, false, true]);
  }
  // 금지어 누적: 1~2회는 삭제+경고만, 3회째에 10분 타임아웃, 타임아웃 뒤 횟수 초기화
  {
    const tracker = new AutoModStrikes({ max: 3, windowMs: 600_000 });
    const { cfg } = makeCfg({
      words: ["금지어"],
      blockInvites: false,
      blockLinks: false,
      spam: null,
      wordStrikes: tracker,
      wordStrikeLimit: 3,
      wordWindowLabel: "10분 안에",
    });
    const r1 = makeMessage({ content: "금지어 1" });
    assert.equal(await enforceAutoMod(r1.message, cfg), true);
    assert.deepEqual(r1.deleted, ["message"]);
    assert.equal(r1.timeouts.length, 0, "1회는 타임아웃 없음");
    assert.match(r1.sent[0].content, /경고 1\/3 \(10분 안에 3회면 10분 타임아웃\)/);

    const r2 = makeMessage({ content: "금지어 2" });
    assert.equal(await enforceAutoMod(r2.message, cfg), true);
    assert.equal(r2.timeouts.length, 0, "2회도 타임아웃 없음");
    assert.match(r2.sent[0].content, /경고 2\/3/);

    const r3 = makeMessage({ content: "금지어 3" });
    assert.equal(await enforceAutoMod(r3.message, cfg), true);
    assert.equal(r3.timeouts.length, 1, "3회째 타임아웃");
    assert.equal(r3.timeouts[0].ms, 600_000);
    assert.match(r3.sent[0].content, /10분 타임아웃 \(금지어 3회 누적\)/);

    const r4 = makeMessage({ content: "금지어 4" });
    assert.equal(await enforceAutoMod(r4.message, cfg), true);
    assert.equal(r4.timeouts.length, 0, "타임아웃 뒤 횟수 초기화");
    assert.match(r4.sent[0].content, /경고 1\/3/);
  }
  // 금지어 타임아웃 횟수 0 = 금지어는 삭제만
  {
    const { cfg } = makeCfg({ words: ["금지어"], blockInvites: false, blockLinks: false, spam: null, wordStrikes: null, wordStrikeLimit: 0 });
    const { message, deleted, timeouts } = makeMessage({ content: "금지어" });
    assert.equal(await enforceAutoMod(message, cfg), true);
    assert.deepEqual(deleted, ["message"]);
    assert.equal(timeouts.length, 0);
  }
  // 꺼져 있거나 서버 밖이면 동작하지 않음
  {
    const { message, deleted } = makeMessage({ content: "https://discord.gg/abc" });
    const { cfg } = makeCfg({ enabled: false });
    assert.equal(await enforceAutoMod(message, cfg), false);
    assert.deepEqual(deleted, []);
    assert.equal(await enforceAutoMod({ ...message, guild: null }, makeCfg().cfg), false);
  }
});

test("게스트 기본 대화: 도구 없이 로컬 모델과 대화하고, 기록을 섞지 않으며, 소유자 명령은 막는다", async () => {
  // 소유자가 공개한 FAQ·지식은 게스트 프롬프트에 들어가고, 비공개 자료는 들어가지 않는다
  const addOwner = async (text) => {
    const said = [];
    await bot.handleMessage({
      text,
      channelId: "c1",
      authorId: "1",
      attachments: [],
      reply: async (t) => void said.push(String(t)),
      send: async (t) => void said.push(String(t)),
      typing: () => () => {},
    });
    return said.join("\n");
  };
  assert.match(await addOwner("!지식 추가 공개 규칙 | 욕설 금지, 서로 존중하기"), /기억했어요/);
  assert.match(await addOwner("!학습 자료 공개 수도 안내 | 대한민국 수도는 서울이다."), /공개/);
  assert.match(await addOwner("!학습 자료 추가 비밀 메모 | 프로젝트 내부 코드는 공개 금지"), /비공개/);
  assert.match(await addOwner("!학습 취향 비밀 취향 메모"), /대화 취향으로 기억/);
  const out = [];
  const send = async (text, authorId = "u2", channelId = "gch", attachments = []) => {
    out.length = 0;
    await bot.handleMessage({
      text,
      channelId,
      authorId,
      attachments,
      reply: async (t) => void out.push(String(t)),
      send: async (t) => void out.push(String(t)),
      typing: () => () => {},
    });
    return out.join("\n");
  };
  requests.length = 0;

  const first = await send("안녕하세요");
  assert.match(first, /게스트 응답: 안녕하세요/);
  assert.equal(requests.length, 1);
  const body1 = requests[0].body;
  assert.equal(body1.tools, undefined, "게스트에게는 도구 스키마를 주지 않음");
  assert.equal(body1.tool_choice, undefined);
  assert.equal(body1.messages[0].role, "system");
  assert.match(body1.messages[0].content, /일반 대화만 합니다/);
  assert.equal(body1.messages.at(-1).role, "user");
  assert.equal(body1.messages.at(-1).content, "안녕하세요");
  assert.ok(!JSON.stringify(body1).includes(ws), "작업 폴더 경로를 프롬프트에 넣지 않음");

  // 두 번째 대화는 같은 사용자·채널의 앞 대화를 이어받고, 질문과 관련된 공개 지식만 참고 자료로 받는다
  requests.length = 0;
  const second = await send("대한민국 수도가 뭐야?");
  assert.match(second, /게스트 응답: 대한민국 수도가 뭐야\?/);
  assert.equal(requests.length, 1);
  const msgs = requests[0].body.messages;
  assert.ok(msgs.some((m) => m.role === "assistant" && m.content === "게스트 응답: 안녕하세요"), "이전 답을 기억");
  assert.ok(msgs.filter((m) => m.role === "user").length >= 2);
  assert.doesNotMatch(msgs[0].content, /욕설 금지, 서로 존중하기/, "질문과 무관한 FAQ는 넣지 않음");
  assert.match(msgs[0].content, /대한민국 수도는 서울이다/, "공개 지식 검색");
  assert.doesNotMatch(msgs[0].content, /프로젝트 내부 코드는 공개 금지/, "비공개 지식은 게스트에게 안 감");
  assert.doesNotMatch(msgs[0].content, /비밀 취향 메모/, "소유자 대화 취향은 게스트에게 안 감");
  assert.doesNotMatch(msgs[0].content, /도구 스키마|작업 폴더 경로/);
  assert.equal(requests[0].body.tools, undefined);

  // 다른 사용자·다른 채널의 기록은 섞이지 않는다
  requests.length = 0;
  await send("새 사람", "u3", "gch");
  assert.equal(requests[0].body.messages.filter((m) => m.role === "user").length, 1);
  assert.ok(!JSON.stringify(requests[0].body.messages).includes("게스트 응답: 안녕하세요"));
  await send("다른 채널", "u2", "gch2");
  assert.equal(requests[0].body.messages.filter((m) => m.role === "user").length, 1);

  // 소유자 명령과 서버 관리는 막고, 모델도 부르지 않는다
  requests.length = 0;
  assert.match(await send("!서버"), /소유자만/);
  assert.match(await send("!상태"), /소유자만/);
  assert.match(await send("!공지 전체 공지"), /소유자만/);
  assert.equal(requests.length, 0);
  assert.match(await send("!도움말"), /기본 대화 도우미/);
  assert.match(await send("!help"), /기본 대화 도우미/);
  assert.equal(requests.length, 0);

  // 이미지 첨부는 처리하지 않고 텍스트만 답한다
  const withImage = await send("이거 봐줘", "u2", "gch", [{ name: "a.png", size: 10, contentType: "image/png", download: async () => Buffer.from("x") }]);
  assert.match(withImage, /게스트 응답: 이거 봐줘/);
  assert.match(withImage, /이미지 첨부는 일반 대화에서 처리하지 않아요/);

  // 내 대화 초기화는 그 사용자·채널 기록만 지운다
  assert.match(await send("!초기화"), /초기화했어요/);
  requests.length = 0;
  await send("초기화 후", "u2", "gch");
  assert.equal(requests[0].body.messages.filter((m) => m.role === "user").length, 1, "초기화 뒤에는 앞 대화가 없음");
  // 다른 사람 기록은 남아 있다
  requests.length = 0;
  await send("나 민수야", "u2", "gch2");
  assert.ok(requests[0].body.messages.filter((m) => m.role === "user").length >= 1);

  // 하루 대화 한도 (GUEST_DAILY_LIMIT=10): u3는 이미 1번 사용, 9번 더 하면 한도
  for (const t of ["둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉", "열"]) {
    assert.match(await send(t, "u3", "gch"), new RegExp(`게스트 응답: ${t}`));
  }
  requests.length = 0;
  assert.match(await send("열하나", "u3", "gch"), /오늘 대화 한도\(10회\)/);
  assert.equal(requests.length, 0);
});

test("무시 채널: 소유자·게스트·멘션 명령도 처리하지 않고 모델도 부르지 않는다", async () => {
  const sent = [];
  for (const authorId of ["1", "u2"]) {
    await bot.handleMessage({
      text: "!도움말",
      channelId: "memo-ch",
      authorId,
      attachments: [],
      reply: async (t) => void sent.push(String(t)),
      send: async (t) => void sent.push(String(t)),
      typing: () => () => {},
    });
    await bot.handleMessage({
      text: "안녕",
      channelId: "memo-ch",
      authorId,
      attachments: [],
      reply: async (t) => void sent.push(String(t)),
      send: async (t) => void sent.push(String(t)),
      typing: () => () => {},
    });
  }
  assert.deepEqual(sent, [], "무시 채널에서는 어떤 응답도 하지 않는다");
  assert.equal(requests.length, 0, "로컬 모델을 호출하지 않는다");
  // 무시 채널의 스레드(부모 채널이 무시 채널)도 마찬가지다
  await bot.handleMessage({
    text: "안녕",
    channelId: "memo-thread",
    authorId: "1",
    channel: { parentId: "memo-ch" },
    attachments: [],
    reply: async (t) => void sent.push(String(t)),
    send: async (t) => void sent.push(String(t)),
    typing: () => () => {},
  });
  assert.deepEqual(sent, []);
  assert.equal(requests.length, 0);
});
