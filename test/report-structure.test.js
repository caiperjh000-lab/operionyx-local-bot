// 업데이트 상세와 학습 보고의 작업 결과 보고 항목(10개 + A/B/C) 구조 시험.
import test from "node:test";
import assert from "node:assert/strict";
import { emptyLearning, learningReportCard } from "../learning.js";
import { parseUpdateDetail, parseUpdateReport, updateDetailCards } from "../updates.js";

const SEP = "\x1f";
const REC = "\x1e";
const NOW = new Date("2026-12-26T03:00:00.000Z");
const SINCE = "2026-12-26T00:00:00.000Z";

const REPORT_LABELS = [
  "1. 최종 결과 요약",
  "2. 실제 변경 내역",
  "3. 테스트 및 검증",
  "4. 기존 기능 영향",
  "5. 보안 영향",
  "6. 운영 및 배포 상태",
  "7. 미해결 문제 및 위험",
  "8. 실행 제한 및 중단 상태",
  "9. 증거 자료",
  "10. 다음 작업 및 사용자 승인",
];

test("업데이트 보고 파싱: 커밋 본문의 10개 항목과 A/B/C를 구조화하고, 없으면 null이다", () => {
  const body = [
    "## 1. 최종 결과 요약: 네이버 검색 수정",
    "상태: 완료 · 승인 범위와 실제 범위 일치",
    "2. 실제 변경 내역:",
    "- `web-tools.js`에 네이버 검색 추가",
    "3. 테스트 및 검증: 자동 테스트에서 검증 완료 (629개 중 598개 통과)",
    "4. 기존 기능 영향: 없음",
    "5. 보안 영향: 없음",
    "6. 운영 및 배포 상태: GitHub 푸시 완료 · 봇 재시작 완료",
    "7. 미해결 문제 및 위험: 없음",
    "8. 실행 제한 및 중단 상태: 해당 없음",
    "9. 증거 자료: 커밋 abc1234",
    "10. 다음 작업 및 사용자 승인: 추가 결정 사항 없음",
    "A. 확인된 사실: 네이버 검색 추가",
    "B. 미확인 사항: 실제 모델 출력",
    "C. 사용자 결정 사항: 추가 결정 사항 없음",
  ].join("\n");
  const raw = `abc1234${SEP}2026-12-26T04:45:00+09:00${SEP}네이버 검색 수정${SEP}${body}${REC}\n\n12\t3\tsrc/a.js\n`;
  const parsed = parseUpdateDetail(raw, { hash: "abc1234", date: "2026-12-26T04:45:00+09:00", subject: "네이버 검색 수정" });
  assert.ok(parsed.report, "구조화된 보고를 읽는다");
  assert.match(parsed.report.summary, /네이버 검색 수정/);
  assert.match(parsed.report.changes, /네이버 검색 추가/);
  assert.match(parsed.report.tests, /자동 테스트에서 검증 완료/);
  assert.match(parsed.report.deploy, /봇 재시작 완료/);
  assert.equal(parsed.report.facts, "네이버 검색 추가");
  assert.equal(parsed.report.unknown, "실제 모델 출력");
  assert.equal(parsed.report.decisions, "추가 결정 사항 없음");
  assert.equal(parsed.report.risks, "없음");

  assert.equal(parseUpdateReport("1. 최종 결과 요약: 제목만 하나 있음"), null, "제목이 하나뿐이면 구조화된 보고로 보지 않는다");
  assert.equal(parseUpdateReport("평범한 커밋 본문입니다."), null);
  const plain = parseUpdateDetail(`abc1234${SEP}2026-12-26T04:45:00+09:00${SEP}일반 커밋${SEP}본문만 있음${REC}\n`, { hash: "abc1234" });
  assert.equal(plain.report, null);
});

test("업데이트 상세 카드: 구조화된 보고가 있으면 적은 항목만 보여 주고, 보고가 없으면 제목·설명·변경 통계만 보여 준다", () => {
  const report = parseUpdateReport([
    "1. 최종 결과 요약: 검색 기능 수정",
    "2. 실제 변경 내역: 네이버 우선 검색",
    "3. 테스트 및 검증: 자동 테스트에서 검증 완료",
    "6. 운영 및 배포 상태: GitHub 푸시 완료 · 실제 봇 적용 완료",
    "A. 확인된 사실: 네이버 검색 추가",
    "C. 사용자 결정 사항: 추가 결정 사항 없음",
  ].join("\n"));
  const structured = updateDetailCards([
    {
      hash: "abc1234", date: "2026-12-26T04:45:00.000Z", subject: "검색 기능 수정",
      body: "", report, files: [{ path: "web-tools.js", added: 10, deleted: 1, binary: false }],
      filesChanged: 1, added: 10, deleted: 1, detailError: "",
    },
  ]);
  const text = String(structured[0]);
  assert.match(text, /1\. 최종 결과 요약: 검색 기능 수정/);
  assert.match(text, /2\. 실제 변경 내역:\n네이버 우선 검색/);
  assert.match(text, /3\. 테스트 및 검증: 자동 테스트에서 검증 완료/);
  assert.match(text, /6\. 운영 및 배포 상태: GitHub 푸시 완료 · 실제 봇 적용 완료/);
  assert.match(text, /A\. 확인된 사실: 네이버 검색 추가/);
  assert.match(text, /C\. 사용자 결정 사항: 추가 결정 사항 없음/);
  assert.ok(!text.includes("확인하지 못함"), "적지 않은 항목은 확인하지 못함으로 채우지 않는다");
  assert.ok(!text.includes("4. 기존 기능 영향"), "내용 없는 항목은 표시하지 않는다");
  assert.ok(!text.includes("B. 미확인 사항"), "내용 없는 항목은 표시하지 않는다");
  assert.match(text, /작업 결과 보고 항목 포함/);

  const plain = updateDetailCards([
    { hash: "def5678", date: "2026-12-26T03:45:00.000Z", subject: "일반 커밋", body: "본문 설명", files: [], filesChanged: 0, added: 0, deleted: 0, detailError: "" },
  ]);
  const plainText = String(plain[0]);
  for (const label of REPORT_LABELS) assert.ok(!plainText.includes(label), `보고가 없는데 항목을 보여 준다: ${label}`);
  assert.ok(!plainText.includes("확인하지 못함"), "보고가 없으면 확인하지 못함으로 채우지 않는다");
  assert.match(plainText, /제목: 일반 커밋/);
  assert.match(plainText, /설명:\n본문 설명/);
  assert.match(plainText, /변경 통계: 변경 없음/);
  assert.ok(!plainText.includes("작업 결과 보고 항목 포함"), "보고가 없으면 꼬리말에도 적지 않는다");
});

test("학습 보고 카드: 10개 보고 항목과 A/B/C를 표시하고 자율 학습 상태를 포함하며 카드 필드가 잘리지 않는다", () => {
  const state = emptyLearning();
  state.knowledge.push(
    { title: "새 지식", text: "내용 ".repeat(10), source: "https://new.example/a", kind: "web", public: false, at: "2026-12-26T01:00:00.000Z", updatedAt: "2026-12-26T01:00:00.000Z", by: "1", helpful: 0, wrong: 0 },
  );
  state.faq.push({ question: "질문?", answer: "답변", by: "1", at: "2026-12-26T01:30:00.000Z", updatedAt: "2026-12-26T01:30:00.000Z" });
  state.questions.push({ text: "모르는 질문?", count: 1, tries: 0, firstAt: "2026-12-26T01:40:00.000Z", lastAt: "2026-12-26T01:40:00.000Z", lastTryAt: "" });
  state.topics.push({ topic: "우주", recency: "", public: null, everyMin: 60, auto: false, by: "1", at: "2026-12-26T00:00:00.000Z", lastRun: "2026-12-26T01:00:00.000Z", lastCount: 2, lastError: "", lastQuery: "우주", expansions: 0, queue: [], searched: [] });
  const card = learningReportCard(state, {
    since: SINCE, now: NOW, limit: 5, intervalHours: 3,
    autonomy: { enabled: true, day: "2026-12-26", dayCount: 6 },
    autonomyLimits: { intervalMin: 60, batch: 2, dailyMax: 10 },
  });
  const text = String(card);
  for (const label of REPORT_LABELS) assert.ok(text.includes(label), `누락: ${label}`);
  assert.match(text, /자율 학습 켜짐 · 오늘 6\/10개/);
  assert.match(text, /A\. 확인된 사실: 최근 3시간 지식 1개 새로/);
  assert.match(text, /B\. 미확인 사항: 학습 자료 내용의 사실 정확성/);
  assert.match(text, /C\. 사용자 결정 사항: 추가 결정 사항 없음/);
  assert.match(text, /작업 결과 보고 항목 포함/);
  const embed = card.toEmbed();
  assert.ok(embed.fields.some((f) => f.name === "A/B/C 마무리"), "카드 전체 길이 제한 때문에 뒤쪽 보고 항목이 잘리지 않는다");

  const noAutonomy = String(learningReportCard(emptyLearning(), { since: SINCE, now: NOW, limit: 3, intervalHours: 3 }));
  assert.match(noAutonomy, /자율 학습 상태: 확인하지 못함/);
  assert.match(noAutonomy, /최근 배운 지식\*\* 최근 3시간 동안 새로 배운 지식이 없어요\./);
});
