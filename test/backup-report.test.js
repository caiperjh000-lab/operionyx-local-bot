// 자동 백업 데이터 보고 카드 시험: 성공·실패 보고, 백업 데이터 요약, 보관 정리, 비밀값·전체 경로 비노출.
import test from "node:test";
import assert from "node:assert/strict";
import { backupReport, formatBackupBytes } from "../backup-report.js";
import { isCard } from "../ui.js";

const NOW = new Date("2026-12-27T07:27:46.000Z"); // 2026-12-27 16:27 KST

test("백업 보고: 성공 시 백업 데이터·포함 항목·건너뜀·보관 정리를 카드로 보여 준다", () => {
  const result = {
    action: "create",
    archive: "C:\\secret-folder\\backups\\operionyx-backup-20261227T072746Z.tar.gz",
    bytes: 125946,
    files: 42,
    dirs: 5,
    contentBytes: 56333,
    createdAt: "2026-12-27T07:27:46.000Z",
    includes: { env: true, state: true, memory: true, workspace: false },
    encrypted: true,
    skipped: { symlinks: 1, special: 0, skippedDirs: 2, ignored: 3, oversize: 1, missing: ["a", "b"] },
    pruned: {
      kept: [{ name: "a" }, { name: "b" }],
      removed: [
        { name: "old1.tar.gz", reason: "keep" },
        { name: "old2.tar.gz", reason: "keep+age" },
      ],
    },
  };
  const card = backupReport({
    ok: true, result, state: { lastAt: "2026-12-27T07:27:46.000Z" }, intervalHours: 24, keep: 7, maxAgeDays: 30, now: NOW,
  });
  assert.equal(isCard(card), true);
  assert.equal(card.title, "💾 백업 데이터 보고");
  assert.equal(card.tone, "ok");
  const text = String(card);
  assert.match(text, /상태: 완료/);
  assert.match(text, /operionyx-backup-20261227T072746Z\.tar\.gz/);
  assert.match(text, /생성: 2026-12-27 16:27 KST/);
  assert.match(text, /크기: 123\.0KB \(원본 데이터 55\.0KB\)/);
  assert.match(text, /파일 42개 · 폴더 5개/);
  assert.match(text, /포함: \.env, 상태 파일, 기억/);
  assert.match(text, /암호화: 적용 \(AES-256-GCM\)/);
  assert.match(text, /건너뜀: 큰 파일 1 · 심볼릭 링크 1 · 제외 규칙 3 · 건너뛴 폴더 2 · 없는 항목 2/);
  assert.match(text, /남긴 백업: 2개/);
  assert.match(text, /정리한 백업: 2개/);
  assert.match(text, /old1\.tar\.gz \(보관 개수 초과\)/);
  assert.match(text, /old2\.tar\.gz \(보관 개수 초과 · 보관 기간 초과\)/);
  assert.match(text, /보관 기준: 최근 7개 · 30일/);
  assert.match(text, /자동 백업: 24시간마다/);
  assert.match(text, /확인 시각 2026-12-27 16:27 KST/);
  assert.ok(!text.includes("secret-folder"), "백업 폴더의 전체 경로는 노출하지 않는다");
  assert.ok(!/password|BACKUP_PASSWORD/i.test(text), "비밀번호는 보고에 넣지 않는다");
  assert.ok(card.toEmbed().fields.length === 4);
});

test("백업 보고: 실패 시 오류·최근 성공·재시도 안내를 보여 준다", () => {
  const card = backupReport({
    ok: false,
    error: "디스크 공간 부족",
    state: { lastAt: "2026-12-26T07:27:00.000Z", lastArchive: "prev.tar.gz", lastBytes: 2048 },
    now: NOW,
  });
  assert.equal(card.title, "⚠️ 백업 데이터 보고 (실패)");
  assert.equal(card.tone, "error");
  const text = String(card);
  assert.match(text, /상태: 실패/);
  assert.match(text, /오류: 디스크 공간 부족/);
  assert.match(text, /최근 성공: 2026-12-26 16:27 KST/);
  assert.match(text, /파일: prev\.tar\.gz/);
  assert.match(text, /크기: 2\.0KB/);
  assert.match(text, /실패 후 1시간 뒤 다시 시도/);
  assert.match(text, /백업 폴더 권한·디스크 공간/);

  const noState = String(backupReport({ ok: false, error: "", now: NOW }));
  assert.match(noState, /오류: 알 수 없는 오류/);
  assert.match(noState, /최근 성공 기록 없음/);
});

test("백업 크기 표기: B·KB·MB를 읽기 쉽게 바꾼다", () => {
  assert.equal(formatBackupBytes(0), "0B");
  assert.equal(formatBackupBytes(512), "512B");
  assert.equal(formatBackupBytes(1536), "1.5KB");
  assert.equal(formatBackupBytes(125946), "123.0KB");
  assert.equal(formatBackupBytes(5 * 1024 * 1024), "5.00MB");
  assert.equal(formatBackupBytes("bad"), "0B");
});
