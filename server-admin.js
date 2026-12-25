// 디스코드 서버 관리 명령 (서버 정보·공지·채널 잠금/슬로우모드·역할·타임아웃·킥·밴).
// 봇 소유자(ALLOWED_USER_IDS)만 부를 수 있고, 명령마다 디스코드 권한과 필요한 값을 확인한 뒤 실행한다.
// discord.js 없이도 시험할 수 있게, 길드·채널·멤버 객체는 넘겨받은 것을 그대로 쓴다.

export const PERM = {
  ADMINISTRATOR: 1n << 3n,
  KICK_MEMBERS: 1n << 1n,
  BAN_MEMBERS: 1n << 2n,
  MANAGE_CHANNELS: 1n << 4n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  MANAGE_ROLES: 1n << 28n,
  MODERATE_MEMBERS: 1n << 40n,
};

const PERM_LABEL = {
  [PERM.KICK_MEMBERS]: "멤버 추방",
  [PERM.BAN_MEMBERS]: "멤버 차단",
  [PERM.MANAGE_CHANNELS]: "채널 관리",
  [PERM.MANAGE_MESSAGES]: "메시지 관리",
  [PERM.MANAGE_ROLES]: "역할 관리",
  [PERM.MODERATE_MEMBERS]: "멤버 타임아웃",
};

const MAX_TIMEOUT_MS = 28 * 24 * 3600 * 1000; // 디스코드 타임아웃 최대 28일

function audit(ctx, text) {
  try {
    ctx.audit?.(text);
  } catch {
    /* 기록 실패는 명령 결과에 영향을 주지 않는다 */
  }
}

function friendlyError(e) {
  const code = e?.code;
  const msg = String(e?.message || e || "");
  if (code === 50013 || /missing permissions/i.test(msg)) return "봇에 이 작업을 할 권한이 없어요. 봇 역할과 채널 권한을 확인하세요.";
  if (code === 50035 || /invalid form body/i.test(msg)) return "입력 값이 디스코드 규칙에 맞지 않아요.";
  if (code === 10013 || /unknown user/i.test(msg)) return "해당 멤버를 찾을 수 없어요.";
  if (code === 10003 || /unknown channel/i.test(msg)) return "해당 채널을 찾을 수 없어요.";
  if (code === 10011 || /unknown role/i.test(msg)) return "해당 역할을 찾을 수 없어요.";
  return msg.replace(/\s+/g, " ").slice(0, 200) || "알 수 없는 오류";
}

function permBits(member) {
  const p = member?.permissions;
  if (!p) return 0n;
  if (typeof p === "bigint") return p;
  if (typeof p === "number") return BigInt(p);
  if (typeof p.bitfield === "bigint") return p.bitfield;
  if (typeof p.bitfield === "number") return BigInt(p.bitfield);
  if (typeof p.bitfield === "string" && /^\d+$/.test(p.bitfield)) return BigInt(p.bitfield);
  return 0n;
}

export function hasPermission(member, bit, guild) {
  if (!member) return false;
  if (guild?.ownerId && String(member.id) === String(guild.ownerId)) return true;
  const p = member.permissions;
  try {
    if (p && typeof p.has === "function") {
      if (p.has(bit)) return true;
      if (bit !== PERM.ADMINISTRATOR && p.has(PERM.ADMINISTRATOR)) return true;
      return false;
    }
  } catch {
    return false;
  }
  try {
    const bits = permBits(member);
    return (bits & bit) === bit || (bit !== PERM.ADMINISTRATOR && (bits & PERM.ADMINISTRATOR) !== 0n);
  } catch {
    return false;
  }
}

function missingPerm(member, bit, guild) {
  const label = PERM_LABEL[bit] || "필요한";
  return `⛔ 이 명령은 ${label} 권한이 있는 사람만 쓸 수 있어요.`;
}

function splitOnce(s) {
  const m = String(s ?? "").trim().match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!m) return [];
  return m[2] === undefined ? [m[1]] : [m[1], m[2]];
}

function cleanReason(text, { required = true } = {}) {
  const v = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!v) return required ? null : "";
  return v.slice(0, 300);
}

/** '10분' · '1시간' · '2일' · '30초' · '10'(분) → 밀리초. 디스코드 타임아웃 범위(1초~28일) 밖이면 null. */
export function parseDurationMs(token) {
  const m = /^(\d+)\s*(초|분|시간|일|s|m|h|d)?$/i.exec(String(token ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const unit = (m[2] || "분").toLowerCase();
  const mult = { 초: 1000, s: 1000, 분: 60_000, m: 60_000, 시간: 3_600_000, h: 3_600_000, 일: 86_400_000, d: 86_400_000 }[unit];
  const ms = n * mult;
  if (!ms || ms < 1000 || ms > MAX_TIMEOUT_MS) return null;
  return ms;
}

function formatDuration(ms) {
  const sec = Math.round(ms / 1000);
  if (sec % 86400 === 0) return `${sec / 86400}일`;
  if (sec % 3600 === 0) return `${sec / 3600}시간`;
  if (sec % 60 === 0) return `${sec / 60}분`;
  return `${sec}초`;
}

function memberMention(id) {
  return `<@${id}>`;
}

function isMentionId(token, prefix) {
  // 실제 디스코드 멘션은 숫자 ID지만, 시험용 가짜 길드 객체에서는 짧은 ID도 쓸 수 있게 한다
  return new RegExp(`^<${prefix}!?([^>\\s]+)>$`).exec(String(token ?? ""));
}

async function resolveMember(guild, token) {
  const m = isMentionId(token, "@") || /^(\d{10,})$/.exec(String(token ?? ""));
  if (!m) return { member: null, reason: "멤버는 멘션(@이름)이나 사용자 ID로 지정해 주세요." };
  const id = m[1];
  let member = guild?.members?.cache?.get?.(id) ?? null;
  if (!member && typeof guild?.members?.fetch === "function") {
    try {
      member = await guild.members.fetch(id);
    } catch {
      member = null;
    }
  }
  if (!member) return { member: null, reason: "해당 멤버를 찾을 수 없어요. 멘션 또는 ID를 확인해 주세요." };
  return { member, reason: "" };
}

function channelCache(guild) {
  const cache = guild?.channels?.cache;
  if (!cache) return [];
  if (typeof cache.values === "function") return [...cache.values()];
  if (Array.isArray(cache)) return cache;
  return Object.values(cache);
}

async function resolveChannelId(guild, id) {
  let ch = guild?.channels?.cache?.get?.(id) ?? null;
  if (!ch && typeof guild?.channels?.fetch === "function") {
    try {
      ch = await guild.channels.fetch(id);
    } catch {
      ch = null;
    }
  }
  return ch;
}

function isChannelToken(token) {
  const t = String(token ?? "");
  return /^<#\d+>$/.test(t) || /^#\S+$/.test(t) || /^\d{10,}$/.test(t);
}

async function resolveChannel(guild, token) {
  const t = String(token ?? "").trim();
  const m = /^<#(\d+)>$/.exec(t);
  if (m) {
    const ch = await resolveChannelId(guild, m[1]);
    return ch ? { channel: ch, reason: "" } : { channel: null, reason: "해당 채널을 찾을 수 없어요." };
  }
  if (/^\d{10,}$/.test(t)) {
    const ch = await resolveChannelId(guild, t);
    return ch ? { channel: ch, reason: "" } : { channel: null, reason: "해당 채널을 찾을 수 없어요." };
  }
  if (t.startsWith("#")) {
    const name = t.slice(1);
    const hit = channelCache(guild).find((c) => c?.name === name);
    return hit ? { channel: hit, reason: "" } : { channel: null, reason: `#${name} 채널을 찾을 수 없어요.` };
  }
  return { channel: null, reason: "" };
}

function roleCache(guild) {
  const cache = guild?.roles?.cache;
  if (!cache) return [];
  if (typeof cache.values === "function") return [...cache.values()];
  if (Array.isArray(cache)) return cache;
  return Object.values(cache);
}

async function resolveRole(guild, token) {
  const m = isMentionId(token, "@&") || /^(\d{10,})$/.exec(String(token ?? ""));
  if (!m) return { role: null, reason: "역할은 역할 멘션(@역할)이나 역할 ID로 지정해 주세요." };
  const id = m[1];
  let role = guild?.roles?.cache?.get?.(id) ?? null;
  if (!role && typeof guild?.roles?.fetch === "function") {
    try {
      role = await guild.roles.fetch(id);
    } catch {
      role = null;
    }
  }
  if (!role) return { role: null, reason: "해당 역할을 찾을 수 없어요. 역할 멘션 또는 ID를 확인해 주세요." };
  return { role, reason: "" };
}

function channelListText(guild) {
  const all = channelCache(guild);
  const typeName = (c) => {
    const t = Number(c?.type);
    if (t === 4) return "카테고리";
    if (t === 2 || t === 13) return "음성";
    if (t === 5) return "공지";
    if (t === 15) return "포럼";
    return "텍스트";
  };
  const shown = all.slice(0, 40).map((c) => `• ${typeName(c)} \`${c.name}\` (${c.id})`);
  return shown.join("\n") + (all.length > 40 ? `\n… 외 ${all.length - 40}개` : "") || "채널이 없어요.";
}

function roleListText(guild) {
  const roles = roleCache(guild).sort((a, b) => (b?.position ?? 0) - (a?.position ?? 0));
  const shown = roles.slice(0, 40).map((r) => `• \`${r.name}\` (${r.id})${typeof r.members?.size === "number" ? ` · 멤버 ${r.members.size}명` : ""}`);
  return shown.join("\n") + (roles.length > 40 ? `\n… 외 ${roles.length - 40}개` : "") || "역할이 없어요.";
}

function memberListText(guild) {
  const cache = guild?.members?.cache;
  const members = cache && typeof cache.values === "function" ? [...cache.values()] : [];
  if (!members.length) return `멤버 ${guild?.memberCount ?? "?"}명 (캐시된 멤버가 없어요. 멘션으로 멤버를 지정하면 바로 찾을 수 있어요.)`;
  const shown = members.slice(0, 30).map((m) => {
    const name = m?.displayName || m?.user?.globalName || m?.user?.username || "이름 없음";
    const tag = m?.user?.discriminator && m.user.discriminator !== "0" ? `#${m.user.discriminator}` : "";
    return `• ${name}${tag ? ` (${m.user.username}${tag})` : ""} (${m.id})`;
  });
  return `캐시된 멤버 ${members.length}명 / 전체 ${guild?.memberCount ?? members.length}명\n${shown.join("\n")}${members.length > 30 ? `\n… 외 ${members.length - 30}명` : ""}`;
}

function serverInfoText(guild) {
  const channels = channelCache(guild);
  const text = channels.filter((c) => [0, 5, 15, 16].includes(Number(c?.type))).length;
  const voice = channels.filter((c) => [2, 13].includes(Number(c?.type))).length;
  const cats = channels.filter((c) => Number(c?.type) === 4).length;
  const roles = roleCache(guild).length;
  const created = guild?.createdAt instanceof Date && !Number.isNaN(guild.createdAt.getTime()) ? guild.createdAt.toISOString().slice(0, 10) : "?";
  return [
    `📊 **${guild?.name ?? "서버"}** 서버 정보`,
    `• 서버 ID: ${guild?.id ?? "?"}`,
    `• 소유자: ${guild?.ownerId ? memberMention(guild.ownerId) : "?"}`,
    `• 멤버: ${guild?.memberCount ?? "?"}명`,
    `• 채널: 텍스트 ${text} · 음성 ${voice} · 카테고리 ${cats}`,
    `• 역할: ${roles}개`,
    `• 부스트: ${guild?.premiumSubscriptionCount ?? 0}개 (레벨 ${guild?.premiumTier ?? 0})`,
    `• 만든 날: ${created}`,
  ].join("\n");
}

function splitMessage(text, size = 1900) {
  const out = [];
  let rest = String(text ?? "");
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n", size);
    if (cut < Math.floor(size * 0.5)) cut = rest.lastIndexOf(" ", size);
    if (cut <= 0) cut = size;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest.trim()) out.push(rest);
  return out.length ? out : [""];
}

async function handleServerInfo(guild, args) {
  const sub = (splitOnce(args)[0] || "").toLowerCase();
  if (!sub || sub === "정보") return serverInfoText(guild);
  if (sub === "members" || sub === "멤버") return memberListText(guild);
  if (sub === "channels" || sub === "채널") return channelListText(guild);
  if (sub === "roles" || sub === "역할") return roleListText(guild);
  return "쓰는 법: `!서버` · `!서버 멤버` · `!서버 채널` · `!서버 역할`";
}

async function handleAnnounce(guild, ctx, args) {
  if (!hasPermission(ctx.member, PERM.MANAGE_MESSAGES, guild)) return missingPerm(ctx.member, PERM.MANAGE_MESSAGES, guild);
  if (!args) return "쓰는 법: `!공지 [#채널] 내용`";
  let channel = ctx.channel || null;
  let content = args;
  const first = splitOnce(args);
  if (first.length && isChannelToken(first[0])) {
    const r = await resolveChannel(guild, first[0]);
    if (!r.channel) return r.reason || "채널을 찾을 수 없어요.";
    channel = r.channel;
    content = first[1] || "";
  }
  if (!channel) return "공지할 채널을 찾을 수 없어요. `!공지 #채널 내용`처럼 채널을 적어 주세요.";
  if (typeof channel.send !== "function") return "이 채널에는 공지를 보낼 수 없어요.";
  if (!content.trim()) return "공지 내용을 적어 주세요. 예: `!공지 #공지사항 오늘 점검 안내`";
  const parts = splitMessage(content, 1900);
  for (const part of parts) {
    await channel.send({ content: part, allowedMentions: { parse: [] } });
  }
  audit(ctx, `공지 by=${ctx.authorId} guild=${guild.id} channel=${channel.id} messages=${parts.length}`);
  const chName = channel.name ? `#${channel.name}` : `<#${channel.id}>`;
  return `📢 ${chName} 채널에 공지를 보냈어요. (${parts.length}개 메시지, 멘션 알림 없음)`;
}

async function handleChannelLock(guild, ctx, args) {
  if (!hasPermission(ctx.member, PERM.MANAGE_CHANNELS, guild)) return missingPerm(ctx.member, PERM.MANAGE_CHANNELS, guild);
  let mode = "lock";
  let target = null;
  for (const tok of String(args ?? "").split(/\s+/).filter(Boolean)) {
    const low = tok.toLowerCase();
    if (low === "lock" || low === "잠금") mode = "lock";
    else if (low === "unlock" || low === "해제") mode = "unlock";
    else if (isChannelToken(tok)) {
      const r = await resolveChannel(guild, tok);
      if (!r.channel) return r.reason || "채널을 찾을 수 없어요.";
      target = r.channel;
    } else return "쓰는 법: `!채널잠금 [#채널]` · `!채널잠금 해제 [#채널]`";
  }
  const channel = target || ctx.channel;
  if (!channel) return "채널을 찾을 수 없어요. `#채널`을 적어 주세요.";
  if (typeof channel.permissionOverwrites?.edit !== "function" || !guild?.roles?.everyone) {
    return "이 채널은 권한을 바꿀 수 없어요.";
  }
  const reason = `${mode === "lock" ? "채널 잠금" : "채널 잠금 해제"}: 요청자 ${ctx.authorId}`;
  if (mode === "lock") {
    await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false }, { reason });
  } else {
    await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: null }, { reason });
  }
  audit(ctx, `${mode === "lock" ? "채널잠금" : "채널잠금해제"} by=${ctx.authorId} guild=${guild.id} channel=${channel.id}`);
  const chName = channel.name ? `#${channel.name}` : `<#${channel.id}>`;
  return mode === "lock" ? `🔒 ${chName} 채널을 잠갔어요. (@everyone 보내기 금지)` : `🔓 ${chName} 채널 잠금을 풀었어요.`;
}

async function handleSlowmode(guild, ctx, args) {
  if (!hasPermission(ctx.member, PERM.MANAGE_CHANNELS, guild)) return missingPerm(ctx.member, PERM.MANAGE_CHANNELS, guild);
  let seconds = null;
  let target = null;
  for (const tok of String(args ?? "").split(/\s+/).filter(Boolean)) {
    if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      if (n > 21600) return "슬로우모드는 0~21600초(6시간) 사이로 정해 주세요.";
      seconds = n;
    } else if (isChannelToken(tok)) {
      const r = await resolveChannel(guild, tok);
      if (!r.channel) return r.reason || "채널을 찾을 수 없어요.";
      target = r.channel;
    } else return "쓰는 법: `!슬로우 초 [#채널]` (예: `!슬로우 10 #일반`, 0은 끔)";
  }
  if (seconds === null) return "슬로우모드 시간(초)을 적어 주세요. 예: `!슬로우 10 #일반` (0은 끔)";
  const channel = target || ctx.channel;
  if (!channel || typeof channel.setRateLimitPerUser !== "function") return "이 채널은 슬로우모드를 바꿀 수 없어요.";
  const reason = `슬로우모드 ${seconds}초: 요청자 ${ctx.authorId}`;
  await channel.setRateLimitPerUser(seconds, reason);
  audit(ctx, `슬로우모드 by=${ctx.authorId} guild=${guild.id} channel=${channel.id} seconds=${seconds}`);
  const chName = channel.name ? `#${channel.name}` : `<#${channel.id}>`;
  return seconds === 0 ? `🐌 ${chName} 슬로우모드를 껐어요.` : `🐌 ${chName} 슬로우모드를 ${seconds}초로 정했어요.`;
}

async function handleRole(guild, ctx, args) {
  const [sub0, rest0 = ""] = splitOnce(args);
  const sub = String(sub0 ?? "").toLowerCase();
  if (sub === "list" || sub === "목록") return roleListText(guild);
  const action = sub === "add" || sub === "부여" ? "add" : sub === "remove" || sub === "회수" || sub === "삭제" ? "remove" : "";
  if (!action) return "쓰는 법: `!역할 부여 @멤버 @역할` · `!역할 회수 @멤버 @역할` · `!역할 목록`";
  if (!hasPermission(ctx.member, PERM.MANAGE_ROLES, guild)) return missingPerm(ctx.member, PERM.MANAGE_ROLES, guild);
  const [memberTok, roleTok] = splitOnce(rest0);
  if (!memberTok || !roleTok) return "쓰는 법: `!역할 부여 @멤버 @역할` · `!역할 회수 @멤버 @역할`";
  const mr = await resolveMember(guild, memberTok);
  if (!mr.member) return mr.reason;
  const rr = await resolveRole(guild, roleTok);
  if (!rr.role) return rr.reason;
  const target = mr.member;
  const role = rr.role;
  if (String(role.id) === String(guild.id) || role.name === "@everyone") return "@everyone 역할은 바꿀 수 없어요.";
  if (role.managed) return "봇이나 연동 서비스가 관리하는 역할은 직접 줄 수 없어요.";
  const me = guild?.members?.me;
  const myTop = me?.roles?.highest?.position;
  if (typeof myTop === "number" && typeof role.position === "number" && role.position >= myTop) {
    return "봇 역할이 대상 역할보다 위에 있어야 해요. 서버 설정에서 봇 역할 순서를 올려 주세요.";
  }
  const reason = `역할 ${action === "add" ? "부여" : "회수"}: 요청자 ${ctx.authorId}`;
  if (action === "add") await target.roles.add(role, reason);
  else await target.roles.remove(role, reason);
  audit(ctx, `역할${action === "add" ? "부여" : "회수"} by=${ctx.authorId} guild=${guild.id} target=${target.id} role=${role.id}`);
  return action === "add" ? `✅ ${memberMention(target.id)} 님에게 \`${role.name}\` 역할을 줬어요.` : `✅ ${memberMention(target.id)} 님에게서 \`${role.name}\` 역할을 회수했어요.`;
}

async function handleTimeout(guild, ctx, args) {
  if (!hasPermission(ctx.member, PERM.MODERATE_MEMBERS, guild)) return missingPerm(ctx.member, PERM.MODERATE_MEMBERS, guild);
  const [targetTok, rest0] = splitOnce(args);
  const [durTok, rest1] = splitOnce(rest0 || "");
  if (!targetTok || !durTok) return "쓰는 법: `!타임아웃 @멤버 10분 사유`";
  const mr = await resolveMember(guild, targetTok);
  if (!mr.member) return mr.reason;
  const target = mr.member;
  if (String(target.id) === String(ctx.member?.id)) return "자기 자신은 타임아웃할 수 없어요.";
  if (guild?.ownerId && String(target.id) === String(guild.ownerId)) return "서버 소유자는 타임아웃할 수 없어요.";
  if (guild?.members?.me?.id && String(target.id) === String(guild.members.me.id)) return "봇 자신은 타임아웃할 수 없어요.";
  const ms = parseDurationMs(durTok);
  if (!ms) return "시간은 `10분`, `1시간`, `2일`, `30초`처럼 1초~28일 사이로 적어 주세요.";
  const reason = cleanReason(rest1);
  if (!reason) return "타임아웃 사유를 꼭 적어 주세요. 예: `!타임아웃 @멤버 10분 반복적인 도배`";
  if (typeof target.timeout !== "function") return "이 멤버는 타임아웃할 수 없어요.";
  await target.timeout(ms, reason);
  audit(ctx, `타임아웃 by=${ctx.authorId} guild=${guild.id} target=${target.id} duration=${formatDuration(ms)} reason=${reason}`);
  return `⏳ ${memberMention(target.id)} 님을 ${formatDuration(ms)} 동안 타임아웃했어요.\n-# 사유: ${reason}`;
}

async function handleKickBan(guild, ctx, args, action) {
  const bit = action === "kick" ? PERM.KICK_MEMBERS : PERM.BAN_MEMBERS;
  if (!hasPermission(ctx.member, bit, guild)) return missingPerm(ctx.member, bit, guild);
  const [targetTok, rest0] = splitOnce(args);
  if (!targetTok) return action === "kick" ? "쓰는 법: `!킥 @멤버 사유`" : "쓰는 법: `!밴 @멤버 사유`";
  const mr = await resolveMember(guild, targetTok);
  if (!mr.member) return mr.reason;
  const target = mr.member;
  if (String(target.id) === String(ctx.member?.id)) return "자기 자신은 대상으로 할 수 없어요.";
  if (guild?.ownerId && String(target.id) === String(guild.ownerId)) return "서버 소유자는 대상으로 할 수 없어요.";
  if (guild?.members?.me?.id && String(target.id) === String(guild.members.me.id)) return "봇 자신은 대상으로 할 수 없어요.";
  const reason = cleanReason(rest0);
  if (!reason) return action === "kick" ? "추방 사유를 꼭 적어 주세요. 예: `!킥 @멤버 규칙 위반`" : "차단 사유를 꼭 적어 주세요. 예: `!밴 @멤버 규칙 위반`";
  if (action === "kick") {
    if (typeof target.kick !== "function") return "이 멤버는 추방할 수 없어요.";
    await target.kick(reason);
    audit(ctx, `킥 by=${ctx.authorId} guild=${guild.id} target=${target.id} reason=${reason}`);
    return `👢 ${memberMention(target.id)} 님을 서버에서 추방했어요.\n-# 사유: ${reason}`;
  }
  if (typeof target.ban !== "function") return "이 멤버는 차단할 수 없어요.";
  await target.ban({ reason });
  audit(ctx, `밴 by=${ctx.authorId} guild=${guild.id} target=${target.id} reason=${reason}`);
  return `🚫 ${memberMention(target.id)} 님을 서버에서 차단했어요.\n-# 사유: ${reason}`;
}

// ── 자동 서버 관리 (자동 모더레이션 · 환영 문구) ──────────────
/**
 * 메시지 글에서 자동 모더레이션에 걸리는 것이 있는지 본다.
 * cfg: { words?: string[], blockInvites?: boolean, blockLinks?: boolean, allowedLinks?: string[] }
 * 돌려주는 값: { kind, reason } 또는 null
 */
function autoModCompact(s) {
  // 띄어쓰기·점·밑줄·기호를 지우고 흔한 숫자/기호 바꿔치기(leet)를 되돌려 '시 발', 'f.u.c.k' 같은 변형도 잡는다.
  return String(s ?? "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\s\u200b-\u200d\ufeff._\-*~^]+/g, "")
    .replace(/[@4]/g, "a")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/0/g, "o")
    .replace(/[5$]/g, "s")
    .replace(/7/g, "t");
}

function normalizeBlockedDomain(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .split("/")[0]
    .split("@").pop()
    .replace(/^www\./, "")
    .replace(/\.$/, "")
    .split(":")[0];
}

function isIpHost(host) {
  const h = String(host ?? "").toLowerCase().replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
  return h.includes(":");
}

export function detectAutoMod(text, cfg = {}) {
  const content = String(text ?? "");
  if (!content.trim()) return null;
  const lower = content.toLowerCase();
  const compact = autoModCompact(content);
  for (const raw of cfg.words || []) {
    const w = String(raw ?? "").trim();
    if (!w) continue;
    if (lower.includes(w.toLowerCase())) return { kind: "word", reason: "금지어 사용" };
    const wc = autoModCompact(w);
    if (wc.length >= 2 && compact.includes(wc)) return { kind: "word", reason: "금지어 사용" };
  }
  if (cfg.blockInvites) {
    if (/(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[^\s]+/i.test(content)) {
      return { kind: "invite", reason: "디스코드 초대 링크" };
    }
  }
  const blockedDomains = (cfg.blockedDomains || []).map(normalizeBlockedDomain).filter(Boolean);
  const hostBlocked = (host) => {
    const h = String(host ?? "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!h) return false;
    return blockedDomains.some((d) => h === d || h.endsWith(`.${d}`));
  };
  const urls = content.match(/https?:\/\/[^\s<>"')]+/gi) || [];
  for (const raw of urls) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (blockedDomains.length && hostBlocked(u.hostname)) return { kind: "blocked-link", reason: "차단된 위험 사이트 링크" };
    if (cfg.blockIpLinks && isIpHost(u.hostname)) return { kind: "blocked-link", reason: "IP 주소 링크" };
  }
  if (blockedDomains.length) {
    // http:// 없이 도메인만 적은 링크도 검사한다 (이메일 주소는 제외).
    for (const m of content.matchAll(/(?:^|[^a-z0-9@._-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?![a-z0-9._-])/gi)) {
      if (hostBlocked(m[1])) return { kind: "blocked-link", reason: "차단된 위험 사이트 링크" };
    }
  }
  if (cfg.blockLinks) {
    const allowed = (cfg.allowedLinks || []).map((x) => String(x ?? "").trim().toLowerCase().replace(/^www\./, "")).filter(Boolean);
    for (const raw of urls) {
      let host = "";
      try {
        host = new URL(raw).hostname.toLowerCase();
      } catch {
        host = raw.toLowerCase();
      }
      const ok = allowed.some((a) => host === a || host.endsWith(`.${a}`));
      if (!ok) return { kind: "link", reason: "허용되지 않은 링크" };
    }
  }
  return null;
}

/** 같은 사람이 같은 채널에 짧은 시간 안에 너무 많이 보냈는지 센다. */
export class AutoModSpam {
  constructor({ limit = 5, windowMs = 10_000 } = {}) {
    this.limit = Math.max(0, Math.floor(Number(limit) || 0));
    this.windowMs = Math.max(1000, Number(windowMs) || 10_000);
    this.map = new Map();
  }
  /** 이번 메시지를 세고, 한도를 넘었으면 true. */
  check(key, now = Date.now()) {
    if (!this.limit) return false;
    const recent = (this.map.get(key) || []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    this.map.set(key, recent);
    if (this.map.size > 2000) {
      for (const [k, v] of this.map) if (!v.some((t) => now - t < this.windowMs)) this.map.delete(k);
    }
    return recent.length >= this.limit;
  }
  reset(key) {
    this.map.delete(key);
  }
}

/** 금지어를 몇 번 썼는지 센다. 정해진 횟수에 이르면 timeout=true를 돌려주고 횟수를 비운다. */
export class AutoModStrikes {
  constructor({ max = 3, windowMs = 10 * 60_000 } = {}) {
    this.max = Math.max(0, Math.floor(Number(max) || 0));
    this.windowMs = Math.max(1000, Number(windowMs) || 10 * 60_000);
    this.map = new Map();
  }
  /** 이번 위반을 세고 { count, timeout }을 돌려준다. max=0이면 세지 않고 timeout=false. */
  hit(key, now = Date.now()) {
    if (!this.max) return { count: 0, timeout: false };
    const recent = (this.map.get(key) || []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    if (recent.length >= this.max) {
      this.map.delete(key);
      return { count: recent.length, timeout: true };
    }
    this.map.set(key, recent);
    if (this.map.size > 5000) {
      for (const [k, v] of this.map) if (!v.some((t) => now - t < this.windowMs)) this.map.delete(k);
    }
    return { count: recent.length, timeout: false };
  }
  reset(key) {
    this.map.delete(key);
  }
}

/** 환영 문구의 {user}, {name}, {server} 자리를 채운다. */
export function renderWelcome(template, { userId = "", userName = "", guildName = "" } = {}) {
  const text = String(template ?? "").trim() || "환영해요, {user}님! {server} 서버에 오신 것을 환영합니다.";
  return text.replaceAll("{user}", userId ? `<@${userId}>` : "새 멤버").replaceAll("{name}", userName || "새 멤버").replaceAll("{server}", guildName || "이");
}

/**
 * 자동 모더레이션을 한 메시지에 적용한다. 걸린 것이 없으면 false, 조치했으면 true.
 * message: 디스코드 메시지 모양({ guild, channel, channelId, author, member, content, delete() })
 * cfg: { enabled, words, blockInvites, blockLinks, allowedLinks, spam, spamLabel, timeoutMin, notice, noticeMs, logChannelId, sendLog, now, log }
 */
export async function enforceAutoMod(message, cfg = {}) {
  if (!cfg.enabled || !message?.guild || !message?.author) return false;
  const guild = message.guild;
  const ownerIds = cfg.ownerIds instanceof Set ? cfg.ownerIds : new Set(cfg.ownerIds || []);
  const authorIsOwner = ownerIds.has(String(message.author.id ?? ""));
  // 소유자(ownerIds)는 예외가 아니다: 걸리면 똑같이 삭제·타임아웃을 시도한다.
  // 다만 다른 관리자('메시지 관리' 권한)는 계속 예외다.
  const exemptStaff = !authorIsOwner;
  const cached = message.member ?? null;
  if (cached && exemptStaff && hasPermission(cached, PERM.MANAGE_MESSAGES, guild)) return false;
  const content = String(message.content ?? "");
  let hit = detectAutoMod(content, cfg);
  if (!hit && cfg.spam) {
    const channelId = message.channelId ?? message.channel?.id ?? "";
    const key = `${guild.id ?? ""}:${channelId}:${message.author.id ?? ""}`;
    if (cfg.spam.check(key, (cfg.now || Date.now)())) hit = { kind: "spam", reason: cfg.spamLabel || "도배" };
  }
  if (!hit) return false;
  let member = cached;
  if (!member && typeof guild.members?.fetch === "function") {
    try {
      member = await guild.members.fetch(message.author.id);
    } catch {
      member = null;
    }
  }
  if (member && exemptStaff && hasPermission(member, PERM.MANAGE_MESSAGES, guild)) return false;

  // 금지어는 몇 번 누적되면 타임아웃할지 정한다. 다른 위반(초대 링크·차단 도메인·도배)은 바로 타임아웃한다.
  let shouldTimeout = true;
  let strikes = 0;
  let strikeLimit = 0;
  if (hit.kind === "word") {
    strikeLimit = Math.max(0, Math.floor(Number(cfg.wordStrikeLimit ?? (cfg.wordStrikes ? cfg.wordStrikes.max : 1)) || 0));
    if (strikeLimit === 0) {
      shouldTimeout = false; // 0 = 금지어는 삭제만
    } else if (cfg.wordStrikes) {
      const key = `${guild.id ?? ""}:${message.author.id ?? ""}`;
      const st = cfg.wordStrikes.hit(key, (cfg.now || Date.now)());
      strikes = st.count;
      shouldTimeout = st.timeout;
    }
  }

  const who = `<@${message.author.id}>`;
  try {
    if (typeof message.delete === "function") await message.delete();
  } catch (e) {
    cfg.log?.warn?.(`자동 모더레이션: 메시지를 지우지 못했습니다 (channel=${message.channelId ?? message.channel?.id ?? "?"}): ${e?.message || e}`);
  }
  let timedOut = false;
  let timeoutFailed = false;
  if (shouldTimeout && cfg.timeoutMin > 0 && member && typeof member.timeout === "function") {
    try {
      await member.timeout(cfg.timeoutMin * 60_000, `자동 모더레이션: ${hit.reason}`);
      timedOut = true;
    } catch (e) {
      timeoutFailed = true;
      cfg.log?.warn?.(`자동 모더레이션: 타임아웃하지 못했습니다 (user=${message.author.id}): ${e?.message || e}`);
    }
  }
  cfg.log?.info?.(
    `자동 모더레이션: guild=${guild.id ?? "?"} channel=${message.channelId ?? message.channel?.id ?? "?"} user=${message.author.id} kind=${hit.kind} reason=${hit.reason} strikes=${strikes}/${strikeLimit || "-"} timeout=${timedOut ? `${cfg.timeoutMin}분` : "없음"}`,
  );
  const timeoutNote = timedOut
    ? ` · ${cfg.timeoutMin}분 타임아웃${strikes > 1 ? ` (금지어 ${strikes}회 누적)` : ""}`
    : timeoutFailed
      ? " · 타임아웃은 적용되지 않았어요(서버 소유자이거나 봇 역할이 낮음)"
      : "";
  const strikeNote =
    hit.kind === "word" && strikeLimit > 0 && !shouldTimeout
      ? ` · 경고 ${strikes}/${strikeLimit}${cfg.timeoutMin > 0 ? ` (${(cfg.wordWindowLabel || "같은 시간 안에")} ${strikeLimit}회면 ${cfg.timeoutMin}분 타임아웃)` : ""}`
      : "";
  const notice = `🛡️ 자동 모더레이션: ${who} 님의 메시지를 삭제했어요 (${hit.reason})${timeoutNote}${strikeNote}`;
  try {
    if (cfg.logChannelId && typeof cfg.sendLog === "function") {
      await cfg.sendLog(notice);
    } else if (cfg.notice !== false && typeof message.channel?.send === "function") {
      const sent = await message.channel.send({ content: notice, allowedMentions: { parse: [] } });
      if (sent && typeof sent.delete === "function") {
        const t = setTimeout(() => sent.delete().catch(() => {}), cfg.noticeMs ?? 8000);
        t.unref?.();
      }
    }
  } catch (e) {
    cfg.log?.warn?.(`자동 모더레이션: 안내를 보내지 못했습니다: ${e?.message || e}`);
  }
  return true;
}

/**
 * 관리 명령을 처리한다. 관리 명령이 아니면 null.
 * ctx: { guild, channel, member, authorId, audit?(line) }
 * 돌려주는 값: 사용자에게 보여 줄 글(문자열) 또는 null
 */
export async function handleServerAdmin(text, ctx = {}) {
  const m = /^(!(?:server|announce|channellock|slowmode|role|timeout|kick|ban))(?:\s+([\s\S]*))?$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const cmd = m[1];
  const args = (m[2] ?? "").trim();
  if (ctx.allowed === false) return "⛔ 서버 관리 명령은 지정된 관리자만 쓸 수 있어요.";
  const guild = ctx.guild;
  if (!guild) return "서버 관리 명령은 서버 채널에서만 쓸 수 있어요.";
  if (!ctx.member) return "권한을 확인할 수 없어요. 서버에서 다시 시도해 주세요.";
  try {
    switch (cmd) {
      case "!server":
        return await handleServerInfo(guild, args);
      case "!announce":
        return await handleAnnounce(guild, ctx, args);
      case "!channellock":
        return await handleChannelLock(guild, ctx, args);
      case "!slowmode":
        return await handleSlowmode(guild, ctx, args);
      case "!role":
        return await handleRole(guild, ctx, args);
      case "!timeout":
        return await handleTimeout(guild, ctx, args);
      case "!kick":
        return await handleKickBan(guild, ctx, args, "kick");
      case "!ban":
        return await handleKickBan(guild, ctx, args, "ban");
      default:
        return null;
    }
  } catch (e) {
    audit(ctx, `관리명령 실패 command=${cmd} by=${ctx.authorId} guild=${guild.id ?? "?"} error=${String(e?.code || e?.name || "")}`);
    return `❌ 실행하지 못했어요: ${friendlyError(e)}`;
  }
}
