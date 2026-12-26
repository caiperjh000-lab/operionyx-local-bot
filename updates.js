// 봇 업데이트 내역: 이 저장소의 로컬 git 커밋 기록을 읽어 디스코드 카드로 만든다.
// git이 없거나 기록을 읽지 못하면 지어내지 않고 오류를 내며, 카드에는 실제 커밋만 표시한다.
import { spawnSync } from "node:child_process";
import { Card, cut } from "./ui.js";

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
