// 봇 업데이트 내역: 이 저장소의 로컬 git 커밋 기록을 읽어 디스코드 카드로 만든다.
// git이 없거나 기록을 읽지 못하면 지어내지 않고 오류를 내며, 카드에는 실제 커밋만 표시한다.
import { spawnSync } from "node:child_process";
import { Card, cut, stripHanja } from "./ui.js";

export const UPDATE_DEFAULT_INTERVAL_HOURS = 3;
export const UPDATE_DEFAULT_LIMIT = 8;
export const UPDATE_SHOW_LIMIT = 5;
export const UPDATE_SOURCE = "로컬 git 저장소";
const KST_OFFSET_MS = 9 * 3600_000;

const pad2 = (n) => String(n).padStart(2, "0");
function kstDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.getTime() + KST_OFFSET_MS);
}
export function updateKstClock(date = new Date()) {
  const d = kstDate(date);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}
function kstShort(date) {
  const d = kstDate(date);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}
function nowOf(now) {
  const v = typeof now === "function" ? now() : now;
  const d = v instanceof Date ? v : new Date(v ?? Date.now());
  return Number.isFinite(d.getTime()) ? d : new Date();
}

/** 설정한 시간대 기준으로 intervalHours시간마다 바뀌는 발송 구간 키 (예: 3시간이면 0~2시, 3~5시 …). */
export function updateBucketKey(date = new Date(), intervalHours = UPDATE_DEFAULT_INTERVAL_HOURS, timeZone = "Asia/Seoul") {
  const interval = Math.max(1, Math.min(24, Math.floor(Number(intervalHours) || UPDATE_DEFAULT_INTERVAL_HOURS)));
  const d = date instanceof Date ? date : new Date(date);
  const fmt = (tz) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
  let parts;
  try {
    parts = fmt(timeZone);
  } catch {
    parts = fmt("UTC");
  }
  const hour = Number(parts.hour) % 24;
  return `${parts.year}-${parts.month}-${parts.day}:${Math.floor(hour / interval)}`;
}

/** git log --pretty=format:%h%x1f%cI%x1f%s%x1e 출력을 커밋 목록으로 바꾼다. 형식이 맞지 않는 줄은 버린다. */
export function parseUpdateLog(text, limit = UPDATE_DEFAULT_LIMIT) {
  const max = Math.max(1, Math.min(50, Math.floor(Number(limit) || UPDATE_DEFAULT_LIMIT)));
  const raw = String(text ?? "");
  const out = [];
  for (const record of raw.split("\x1e")) {
    const rec = record.replace(/^\r?\n+/, "").trim();
    if (!rec) continue;
    const parts = rec.split("\x1f");
    if (parts.length < 3) continue;
    const hash = parts[0].trim();
    const dateText = parts[1].trim();
    const subject = parts.slice(2).join("\x1f").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
    if (!/^[0-9a-f]{7,40}$/i.test(hash) || !subject) continue;
    const ms = Date.parse(dateText);
    if (!Number.isFinite(ms)) continue;
    out.push({ hash, date: new Date(ms).toISOString(), subject: cut(subject, 160) });
    if (out.length >= max) break;
  }
  return out;
}

function defaultRunGit(args) {
  const r = spawnSync("git", args, { encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  if (r.error) throw new Error(`git을 실행하지 못했어요 (${r.error.code || "오류"})`);
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

/**
 * 로컬 git 저장소에서 최근 커밋을 읽는다.
 * previousHash가 있으면 그 커밋보다 위에 있는 새 커밋만 newCommits로 돌려준다.
 */
export async function fetchUpdateReport({ cwd = process.cwd(), limit = UPDATE_DEFAULT_LIMIT, previousHash = "", now = () => new Date(), runGit = defaultRunGit } = {}) {
  const max = Math.max(1, Math.min(20, Math.floor(Number(limit) || UPDATE_DEFAULT_LIMIT)));
  const args = ["-C", String(cwd), "log", "-n", String(max), "--date=iso-strict", "--pretty=format:%h%x1f%cI%x1f%s%x1e"];
  const result = await runGit(args);
  if (!result || Number(result.status) !== 0) {
    const first = String(result?.stderr || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "알 수 없는 오류";
    throw new Error(`업데이트 내역을 읽지 못했어요: ${cut(first.replace(/[\x00-\x1f\x7f]/g, " "), 120)}`);
  }
  const commits = parseUpdateLog(result.stdout, max);
  const prev = String(previousHash ?? "").trim();
  let newCommits = commits;
  if (prev) {
    const idx = commits.findIndex((c) => c.hash.toLowerCase() === prev.toLowerCase());
    newCommits = idx >= 0 ? commits.slice(0, idx) : commits;
  }
  return { commits, newCommits, previousHash: prev, fetchedAt: nowOf(now).toISOString(), limit: max };
}

const commitLine = (c) => `• ${c.hash} · ${kstShort(c.date)} · ${c.subject}`;

function cleanPlain(text) {
  return stripHanja(String(text ?? ""))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ")
    .replace(/\r\n/g, "\n")
    .trim();
}

// 작업 결과 보고 항목(10개)과 A/B/C 마무리. 커밋 메시지 본문에 이 제목으로 나눠 적으면 상세 카드가 그 내용을 그대로 보여 준다.
const UPDATE_REPORT_SECTIONS = [
  ["summary", "최종 결과 요약"],
  ["changes", "실제 변경 내역"],
  ["tests", "테스트 및 검증"],
  ["impact", "기존 기능 영향"],
  ["security", "보안 영향"],
  ["deploy", "운영 및 배포 상태"],
  ["risks", "미해결 문제 및 위험"],
  ["limits", "실행 제한 및 중단 상태"],
  ["evidence", "증거 자료"],
  ["next", "다음 작업 및 사용자 승인"],
  ["facts", "A. 확인된 사실"],
  ["unknown", "B. 미확인 사항"],
  ["decisions", "C. 사용자 결정 사항"],
];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function reportHeading(rawLine) {
  let s = String(rawLine ?? "").trim();
  if (!s) return null;
  s = s.replace(/^#{1,6}\s*/, "").replace(/\*\*/g, "").trim();
  for (const [key, label] of UPDATE_REPORT_SECTIONS) {
    const m = new RegExp(`^(?:(?:10|[1-9])[.)]\\s*)?${escapeRe(label)}(?:\\s*[:：-]\\s*|\\s+|$)(.*)$`).exec(s);
    if (m) return { key, inline: (m[1] || "").trim() };
  }
  return null;
}

/**
 * 커밋 메시지 본문에서 작업 결과 보고 항목을 읽는다.
 * "1. 최종 결과 요약: ..." 같은 제목이 두 개 이상 있을 때만 구조화된 보고로 보고, 없으면 null.
 */
export function parseUpdateReport(body) {
  const sections = {};
  let current = "";
  let headings = 0;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const h = reportHeading(line);
    if (h) {
      current = h.key;
      headings += 1;
      if (!sections[current]) sections[current] = [];
      if (h.inline) sections[current].push(h.inline);
      continue;
    }
    if (current) sections[current].push(line);
  }
  if (headings < 2) return null;
  const out = {};
  for (const [key] of UPDATE_REPORT_SECTIONS) {
    out[key] = (sections[key] || []).join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  return out;
}

/** git show --numstat --format=%h%x1f%cI%x1f%s%x1f%b%x1e 출력에서 커밋 설명·바뀐 파일 통계를 읽는다. */
export function parseUpdateDetail(text, { hash = "", date = "", subject = "" } = {}) {
  const raw = String(text ?? "");
  const sep = raw.indexOf("\x1e");
  const head = sep >= 0 ? raw.slice(0, sep) : raw;
  const parts = head.split("\x1f");
  const parsedHash = String(parts[0] ?? "").trim();
  const parsedDate = String(parts[1] ?? "").trim();
  const parsedSubject = parts[2] ?? "";
  const parsedMs = Date.parse(parsedDate);
  const body = cleanPlain(parts.slice(3).join("\x1f"))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const rest = sep >= 0 ? raw.slice(sep + 1) : "";
  const files = [];
  let added = 0;
  let deleted = 0;
  for (const line of rest.split(/\r?\n/)) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    const file = stripHanja(m[3]).replace(/[\x00-\x1f\x7f]/g, " ").trim();
    if (!file) continue;
    const binary = m[1] === "-" && m[2] === "-";
    const a = binary ? 0 : Number(m[1]) || 0;
    const d = binary ? 0 : Number(m[2]) || 0;
    files.push({ path: file, added: a, deleted: d, binary });
    added += a;
    deleted += d;
  }
  const finalSubject = String(subject || parsedSubject).replace(/\s+/g, " ").trim();
  return {
    hash: String(hash || parsedHash).trim(),
    date: date || (Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : ""),
    subject: cut(stripHanja(finalSubject), 160),
    body: cut(body, 2000),
    report: parseUpdateReport(body),
    files,
    filesChanged: files.length,
    added,
    deleted,
    detailError: "",
  };
}

/** 커밋마다 상세 설명(본문)과 바뀐 파일·줄 수를 git에서 읽는다. 읽지 못한 커밋은 오류를 적고 계속한다. */
export async function fetchUpdateDetails({ cwd = process.cwd(), commits = [], runGit = defaultRunGit } = {}) {
  const list = Array.isArray(commits) ? commits : [];
  const out = [];
  for (const c of list) {
    const hash = String(c?.hash ?? "").trim();
    if (!/^[0-9a-f]{7,40}$/i.test(hash)) continue;
    const args = [
      "-C", String(cwd), "show", "--no-ext-diff", "--no-renames", "--numstat", "--date=iso-strict",
      "--format=%h%x1f%cI%x1f%s%x1f%b%x1e", hash,
    ];
    try {
      const result = await runGit(args);
      if (!result || Number(result.status) !== 0) {
        const first = String(result?.stderr || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "알 수 없는 오류";
        out.push({
          ...c,
          body: "", files: [], filesChanged: 0, added: 0, deleted: 0,
          detailError: cut(cleanPlain(first), 160),
        });
        continue;
      }
      out.push(parseUpdateDetail(result.stdout, c));
    } catch (e) {
      out.push({
        ...c,
        body: "", files: [], filesChanged: 0, added: 0, deleted: 0,
        detailError: cut(cleanPlain(e?.message || e), 160),
      });
    }
  }
  return out;
}

/** 봇 업데이트 상세 카드: 커밋 설명·바뀐 파일 통계와 작업 결과 보고 항목(10개 + A/B/C)을 보여 준다. */
export function updateDetailCards(details, { fetchedAt = new Date().toISOString(), maxBody = 3600 } = {}) {
  const commits = Array.isArray(details) ? details : [];
  if (!commits.length) return [];
  const blocks = commits.map((c, idx) => {
    const dateText = c.date ? `${kstShort(c.date)} KST` : "시각 없음";
    const body = cleanPlain(c.body).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const report = c.report && typeof c.report === "object" ? c.report : null;
    const section = (key) => cut(cleanPlain(report?.[key] || ""), 700);
    const hash = cleanPlain(c.hash);
    const files = Array.isArray(c.files) ? c.files : [];
    const lines = [
      `**${idx + 1}. ${hash} · ${dateText}**`,
      `제목: ${cut(cleanPlain(c.subject) || "(제목 없음)", 180)}`,
      `1. 최종 결과 요약: ${section("summary") || "확인하지 못함 (커밋 메시지에 보고 없음)"}`,
      "2. 실제 변경 내역:",
    ];
    if (section("changes")) lines.push(section("changes"));
    if (!report) {
      lines.push(body ? `설명:\n${cut(body, 1200)}` : "설명: 커밋 메시지에 별도 설명이 없어 바뀐 파일과 통계로 정리했어요.");
    }
    if (c.detailError) {
      lines.push(`변경 내용을 읽지 못했어요: ${cut(cleanPlain(c.detailError), 160)}`);
    } else if (c.filesChanged || files.length) {
      const hasBinary = files.some((f) => f.binary);
      lines.push(`변경 통계: 파일 ${c.filesChanged ?? files.length}개 · +${c.added || 0}줄 · -${c.deleted || 0}줄${hasBinary ? " (바이너리 포함)" : ""}`);
      const shown = files.slice(0, 14);
      if (shown.length) {
        const fileLines = shown.map((f) => `• ${cleanPlain(f.path)}${f.binary ? " (바이너리)" : ` (+${f.added || 0}/-${f.deleted || 0})`}`);
        if (files.length > shown.length) fileLines.push(`… 외 ${files.length - shown.length}개 파일`);
        lines.push(`바뀐 파일:\n${fileLines.join("\n")}`);
      }
    } else {
      lines.push("변경 통계: 바뀐 파일 없음");
    }
    const fixed = [
      ["tests", "3. 테스트 및 검증", "확인하지 못함"],
      ["impact", "4. 기존 기능 영향", "확인하지 못함"],
      ["security", "5. 보안 영향", "확인하지 못함"],
      ["deploy", "6. 운영 및 배포 상태", `로컬 커밋 ${hash} · GitHub 푸시/PR/main 반영/봇 적용·재시작 확인하지 못함`],
      ["risks", "7. 미해결 문제 및 위험", "확인하지 못함"],
      ["limits", "8. 실행 제한 및 중단 상태", "확인하지 못함"],
      ["evidence", "9. 증거 자료", `커밋 ${hash} · 변경 통계·바뀐 파일`],
      ["next", "10. 다음 작업 및 사용자 승인", "확인하지 못함"],
    ];
    for (const [key, label, fallback] of fixed) {
      lines.push(`${label}: ${section(key) || fallback}`);
    }
    const factFallback = `로컬 커밋 ${hash} · 제목 · 바뀐 파일 ${c.filesChanged ?? files.length}개 (+${c.added || 0}/-${c.deleted || 0})${c.detailError ? ` · 상세 읽기 실패: ${cut(cleanPlain(c.detailError), 120)}` : ""}`;
    lines.push(`A. 확인된 사실: ${section("facts") || factFallback}`);
    lines.push(`B. 미확인 사항: ${section("unknown") || (report ? "확인하지 못함" : "테스트·영향·보안·배포·위험·다음 작업은 커밋 메시지에 기록 없음")}`);
    lines.push(`C. 사용자 결정 사항: ${section("decisions") || (report ? "확인하지 못함" : "확인하지 못함 (커밋 메시지에 기록 없음)")}`);
    return lines.join("\n");
  });
  const maxLen = Math.max(1200, Math.min(3900, Math.floor(Number(maxBody) || 3600)));
  const pages = [];
  let cur = [];
  let curLen = 0;
  for (const b of blocks) {
    const addLen = (cur.length ? 2 : 0) + b.length;
    if (cur.length && curLen + addLen > maxLen) {
      pages.push(cur);
      cur = [];
      curLen = 0;
    }
    curLen += (cur.length ? 2 : 0) + b.length;
    cur.push(b);
  }
  if (cur.length) pages.push(cur);
  return pages.map(
    (page, idx) =>
      new Card({
        title: `📋 업데이트 상세 ${idx + 1}/${pages.length} · ${commits.length}건`,
        tone: "info",
        body: page.join("\n\n"),
        footer: `출처: ${UPDATE_SOURCE} · 확인 시각 ${updateKstClock(new Date(fetchedAt))} KST · 커밋 설명과 바뀐 파일 통계 · 작업 결과 보고 항목 포함`,
      }),
  );
}

/** 봇 업데이트 내역 카드. 새 커밋이 있으면 새 커밋을, 없으면 최근 커밋 내역을 보여 준다. */
export function updateCard(report, { intervalHours = UPDATE_DEFAULT_INTERVAL_HOURS } = {}) {
  const commits = Array.isArray(report?.commits) ? report.commits : [];
  const newCommits = Array.isArray(report?.newCommits) ? report.newCommits : [];
  const fetchedAt = report?.fetchedAt || new Date().toISOString();
  const shownLimit = UPDATE_SHOW_LIMIT;
  const fields = [];
  if (newCommits.length) {
    const shown = newCommits.slice(0, shownLimit);
    const lines = shown.map(commitLine);
    if (newCommits.length > shown.length) lines.push(`… 외 ${newCommits.length - shown.length}건`);
    fields.push({ name: `🆕 새 업데이트 ${newCommits.length}건`, value: lines.join("\n") });
    const older = commits.slice(newCommits.length, newCommits.length + 3);
    if (older.length) fields.push({ name: "🕘 그 전 업데이트", value: older.map(commitLine).join("\n") });
  } else {
    const shown = commits.slice(0, shownLimit);
    const lines = shown.map(commitLine);
    if (commits.length > shown.length) lines.push(`… 외 ${commits.length - shown.length}건`);
    fields.push({ name: "🕘 최근 업데이트", value: lines.length ? lines.join("\n") : "표시할 업데이트 내역이 없습니다." });
  }
  const latest = commits[0];
  const interval = Math.max(1, Math.min(24, Math.floor(Number(intervalHours) || UPDATE_DEFAULT_INTERVAL_HOURS)));
  return new Card({
    title: "🔄 봇 업데이트 내역",
    tone: newCommits.length ? "ok" : "info",
    body: newCommits.length ? `새 업데이트가 ${newCommits.length}건 있어요.` : "새 업데이트는 없어요.",
    fields,
    footer: `출처: ${UPDATE_SOURCE} · 확인 시각 ${updateKstClock(new Date(fetchedAt))} KST${latest ? ` · 최신 ${latest.hash}` : ""} · ${interval}시간마다 확인`,
  });
}
