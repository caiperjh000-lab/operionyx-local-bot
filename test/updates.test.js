// 봇 업데이트 내역 시험: git 로그 파싱, 새 커밋 판별, 발송 구간, 디스코드 카드 (실제 git 없이).
import test from "node:test";
import assert from "node:assert/strict";
import { fetchUpdateReport, parseUpdateLog, updateBucketKey, updateCard, updateKstClock } from "../updates.js";
import { isCard } from "../ui.js";

const FIXED_NOW = () => new Date("2026-12-26T04:45:00.000Z"); // 2026-12-26 13:45:00 KST
const SEP = "\x1f";
const REC = "\x1e";
const logLine = (hash, date, subject) => `${hash}${SEP}${date}${SEP}${subject}${REC}`;

test("업데이트 발송 구간·git 로그 파싱·한국 시간 표시", () => {
  assert.equal(updateBucketKey(new Date("2026-12-26T00:00:00Z"), 3, "Asia/Seoul"), "2026-12-26:3");
  assert.equal(updateBucketKey(new Date("2026-12-26T05:59:00Z"), 3, "Asia/Seoul"), "2026-12-26:4");
  assert.equal(updateBucketKey(new Date("2026-12-26T06:00:00Z"), 3, "Asia/Seoul"), "2026-12-26:5");
  assert.equal(updateBucketKey(new Date("2026-12-26T16:00:00Z"), 3, "Asia/Seoul"), "2026-12-27:0");
  assert.equal(updateBucketKey(new Date("2026-12-26T04:45:00Z"), 6, "Asia/Seoul"), "2026-12-26:2");
  assert.equal(updateBucketKey(new Date("2026-12-26T04:45:00Z"), 0, "Asia/Seoul"), updateBucketKey(new Date("2026-12-26T04:45:00Z"), 3, "Asia/Seoul"));
  assert.equal(updateKstClock(new Date("2026-12-26T04:45:05Z")), "2026-12-26 13:45:05");

  const raw = [
    logLine("abc1234", "2026-12-26T13:45:00+09:00", "대구 교통 실시간 추가"),
    logLine("def5678", "2026-12-26T10:00:00+09:00", "줄바꿈\t섞인 제목\x07 정리"),
    logLine("not-a-hash", "2026-12-26T09:00:00+09:00", "버릴 커밋"),
    logLine("999aaaa", "not-a-date", "날짜 이상"),
    logLine("888bbbb", "2026-12-26T08:00:00+09:00", "   "),
    logLine("dddd444", "2026-12-26T07:00:00+09:00", "아주 긴 제목 ".repeat(40)),
  ].join("\n");
  const parsed = parseUpdateLog(raw, 10);
  assert.equal(parsed.length, 3, "형식이 맞지 않는 줄은 버린다");
  assert.deepEqual(parsed[0], { hash: "abc1234", date: "2026-12-26T04:45:00.000Z", subject: "대구 교통 실시간 추가" });
  assert.equal(parsed[1].subject, "줄바꿈 섞인 제목 정리");
  assert.equal(parsed[2].subject.length, 160, "긴 제목은 자른다");
  assert.equal(parseUpdateLog(raw, 1).length, 1, "limit만큼만 남긴다");
  assert.deepEqual(parseUpdateLog("", 5), []);
  assert.deepEqual(parseUpdateLog(null, 5), []);
});

test("업데이트 읽기: 로컬 git 커밋을 읽고 이전 커밋보다 새로운 것만 newCommits로 가른다", async () => {
  const out = [
    logLine("aaaa111", "2026-12-26T13:40:00+09:00", "최신 업데이트"),
    logLine("bbbb222", "2026-12-26T12:00:00+09:00", "그 전 업데이트"),
    logLine("cccc333", "2026-12-26T11:00:00+09:00", "더 전 업데이트"),
  ].join("");
  const calls = [];
  const runGit = async (args) => {
    calls.push(args);
    return { status: 0, stdout: out, stderr: "" };
  };
  const first = await fetchUpdateReport({ cwd: "C:/repo", previousHash: "", now: FIXED_NOW, runGit });
  assert.deepEqual(calls[0].slice(0, 6), ["-C", "C:/repo", "log", "-n", "8", "--date=iso-strict"]);
  assert.equal(calls[0][6], "--pretty=format:%h%x1f%cI%x1f%s%x1e");
  assert.equal(first.commits.length, 3);
  assert.equal(first.newCommits.length, 3, "처음에는 최근 커밋을 모두 새 업데이트로 보여 준다");
  assert.equal(first.fetchedAt, "2026-12-26T04:45:00.000Z");

  const second = await fetchUpdateReport({ cwd: "C:/repo", previousHash: "bbbb222", now: FIXED_NOW, runGit });
  assert.deepEqual(second.newCommits.map((c) => c.hash), ["aaaa111"]);
  const same = await fetchUpdateReport({ cwd: "C:/repo", previousHash: "aaaa111", now: FIXED_NOW, runGit });
  assert.deepEqual(same.newCommits, [], "최신 커밋이 이미 보낸 것이면 새 커밋 없음");
  const unknown = await fetchUpdateReport({ cwd: "C:/repo", previousHash: "ffff999", now: FIXED_NOW, runGit });
  assert.equal(unknown.newCommits.length, 3, "이전 커밋이 최근 목록에 없으면 목록의 커밋을 새것으로 본다");

  await fetchUpdateReport({ cwd: "C:/repo", limit: 2, now: FIXED_NOW, runGit });
  assert.equal(calls[calls.length - 1][3], "-n");
  assert.equal(calls[calls.length - 1][4], "2");

  // git 오류·읽기 실패는 지어내지 않고 오류로 알린다
  await assert.rejects(
    () => fetchUpdateReport({ cwd: "C:/repo", runGit: async () => ({ status: 128, stdout: "", stderr: "fatal: not a git repository\n" }) }),
    /fatal: not a git repository/,
  );
  await assert.rejects(() => fetchUpdateReport({ cwd: "C:/repo", runGit: async () => { throw new Error("git을 실행하지 못했어요 (ENOENT)"); } }), /ENOENT/);
  const empty = await fetchUpdateReport({ cwd: "C:/repo", runGit: async () => ({ status: 0, stdout: "", stderr: "" }), now: FIXED_NOW });
  assert.deepEqual(empty.commits, []);
});

test("업데이트 카드: 새 커밋·최근 내역을 보여 주고, 없으면 지어내지 않는다", () => {
  const commits = [
    { hash: "aaaa111", date: "2026-12-26T04:45:00.000Z", subject: "최신 업데이트" },
    { hash: "bbbb222", date: "2026-12-26T03:00:00.000Z", subject: "그 전 업데이트" },
    { hash: "cccc333", date: "2026-12-26T01:00:00.000Z", subject: "더 전 업데이트" },
  ];
  const withNew = updateCard(
    { commits, newCommits: commits.slice(0, 1), fetchedAt: "2026-12-26T04:45:00.000Z" },
    { intervalHours: 3 },
  );
  assert.equal(isCard(withNew), true);
  assert.equal(withNew.title, "🔄 봇 업데이트 내역");
  assert.equal(withNew.tone, "ok");
  assert.equal(withNew.body, "새 업데이트가 1건 있어요.");
  const newText = String(withNew);
  assert.match(newText, /🆕 새 업데이트 1건/);
  assert.match(newText, /• aaaa111 · 2026-12-26 13:45 · 최신 업데이트/);
  assert.match(newText, /🕘 그 전 업데이트/);
  assert.match(newText, /• bbbb222 · 2026-12-26 12:00 · 그 전 업데이트/);
  assert.match(newText, /출처: 로컬 git 저장소 · 확인 시각 2026-12-26 13:45:00 KST · 최신 aaaa111 · 3시간마다 확인/);

  const noNew = updateCard({ commits, newCommits: [], fetchedAt: "2026-12-26T04:45:00.000Z" }, { intervalHours: 6 });
  assert.equal(noNew.tone, "info");
  assert.equal(noNew.body, "새 업데이트는 없어요.");
  const noNewText = String(noNew);
  assert.match(noNewText, /🕘 최근 업데이트/);
  assert.match(noNewText, /• aaaa111 · 2026-12-26 13:45 · 최신 업데이트/);
  assert.match(noNewText, /• cccc333 · 2026-12-26 10:00 · 더 전 업데이트/);
  assert.match(noNewText, /6시간마다 확인/);
  assert.ok(!noNewText.includes("🆕"));

  // 새 커밋이 5개를 넘으면 5개만 보여 주고 나머지는 건수로 적는다
  const many = Array.from({ length: 7 }, (_, i) => ({
    hash: `hash${String(i + 1).padStart(3, "0")}`,
    date: `2026-12-26T0${i}:00:00.000Z`,
    subject: `커밋 ${i + 1}`,
  }));
  const manyCard = String(updateCard({ commits: many, newCommits: many, fetchedAt: "2026-12-26T04:45:00.000Z" }));
  assert.match(manyCard, /🆕 새 업데이트 7건/);
  assert.match(manyCard, /커밋 5/);
  assert.ok(!manyCard.includes("커밋 6"));
  assert.match(manyCard, /… 외 2건/);

  const empty = String(updateCard({ commits: [], newCommits: [], fetchedAt: "2026-12-26T04:45:00.000Z" }, { intervalHours: 3 }));
  assert.match(empty, /새 업데이트는 없어요/);
  assert.match(empty, /표시할 업데이트 내역이 없습니다/);
  assert.ok(!/null|undefined|NaN/.test(empty));
  assert.ok(!/null|undefined|NaN/.test(manyCard));
});
