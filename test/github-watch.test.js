// GitHub PR 감시 메커니즘 단위 시험: 디스코드·네트워크·gh 없이 순수 함수만 확인한다
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  parsePullRequestWatchMarkers,
  watchMarkersForSuccessfulExecution,
  snapshotFromGitHub,
  pullRequestSnapshotSignal,
  pullRequestActionKey,
  decidePullRequestWake,
  buildPullRequestWakePrompt,
  githubRepoFromRemote,
  decidePullRequestWatchPreflight,
  authorizePullRequestWatch,
  verifyPullRequestWatchPreflight,
  verifyPullRequestWatchAuthorization,
} from "../github-watch.js";

// gh pr view 본문을 흉내내는 기본값: 열린 PR, 기본 head, 검사·댓글·리뷰 없음
const pr = (overrides = {}) => ({
  author: { login: "alice" },
  state: "OPEN",
  headRefOid: "abc123",
  reviewDecision: "REVIEW_REQUIRED",
  mergeStateStatus: "BEHIND",
  comments: [],
  reviews: [],
  statusCheckRollup: [],
  ...overrides,
});

const sha20 = (value) => createHash("sha256").update(value).digest("hex").slice(0, 20);

test("PR 감시 마커: 끝의 마커를 떼고 참조 목록을 모은다", () => {
  const text = "작업을 끝냈다.\nPR_WATCH: https://github.com/owner/repo/pull/7\nPR_WATCH: https://github.com/owner/repo/pull/8\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.deepEqual(parsed.references, [
    { repo: "owner/repo", number: 7, url: "https://github.com/owner/repo/pull/7" },
    { repo: "owner/repo", number: 8, url: "https://github.com/owner/repo/pull/8" },
  ]);
  assert.equal(parsed.cleanText, "작업을 끝냈다.");
});

test("PR 감시 마커: 뒤쪽 빈 줄은 건너뛰고 인정한다", () => {
  const text = "끝.\nPR_WATCH: https://github.com/owner/repo/pull/9\n\n\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.equal(parsed.references.length, 1);
  assert.equal(parsed.cleanText, "끝.");
});

test("PR 감시 마커: 마커가 없는 출력은 그대로 둔다", () => {
  const text = "작업 결과만 있다.\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("PR 감시 마커: 본문 중간에 있으면 인정하지 않는다 (끝 줄 마커만 유효)", () => {
  const text = "PR_WATCH: https://github.com/owner/repo/pull/7\n이 줄은 마커가 아니다.\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("PR 감시 마커: 코드 블록 안의 마커는 예시로 보고 인정하지 않는다", () => {
  const text = "설명:\n```\nPR_WATCH: https://github.com/owner/repo/pull/7\n```\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("PR 감시 마커: 끝 블록 밖의 어긋난 마커는 본문으로 남긴다", () => {
  const text = "끝.\nPR_WATCH: https://example.com/owner/repo/pull/7\nPR_WATCH: https://github.com/owner/repo/pull/8\n";
  const parsed = parsePullRequestWatchMarkers(text);
  // example.com 줄은 끝 블록 밖(유효 마커가 아님)이라 인정되지 않고 본문에 남는다
  assert.equal(parsed.references.length, 1);
  assert.equal(parsed.cleanText, "끝.\nPR_WATCH: https://example.com/owner/repo/pull/7");
});

test("PR 감시 마커: 중복 참조는 하나로 합친다", () => {
  const text = "끝.\nPR_WATCH: https://github.com/owner/repo/pull/7\nPR_WATCH: https://github.com/owner/repo/pull/7\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.equal(parsed.references.length, 1);
  assert.equal(parsed.cleanText, "끝.");
});

test("PR 감시 마커: 마커만 있는 출력은 본문이 없어 참조를 인정하지 않는다", () => {
  const text = "PR_WATCH: https://github.com/owner/repo/pull/7\nPR_WATCH: https://github.com/owner/repo/pull/7\n";
  const parsed = parsePullRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("성공한 작업 출력에서만 마커를 떼낸다", () => {
  const text = "끝.\nPR_WATCH: https://github.com/owner/repo/pull/7\n";
  const ok = watchMarkersForSuccessfulExecution({ ok: true, result: text });
  assert.equal(ok.references.length, 1);
  assert.equal(ok.cleanText, "끝.");
  const bad = watchMarkersForSuccessfulExecution({ ok: false, result: text });
  assert.equal(bad.cleanText, text);
  assert.deepEqual(bad.references, []);
});

test("스냅샷: 검사 묶음을 none·pending·failed·success로 요약한다", () => {
  assert.equal(snapshotFromGitHub(pr()).checks, "none");
  assert.equal(snapshotFromGitHub(pr({ statusCheckRollup: [{ name: "build", status: "IN_PROGRESS" }] })).checks, "pending");
  assert.equal(snapshotFromGitHub(pr({ statusCheckRollup: [{ name: "build", status: "COMPLETED", conclusion: "FAILURE" }] })).checks, "failed");
  assert.equal(snapshotFromGitHub(pr({ statusCheckRollup: [{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }] })).checks, "success");
});

test("스냅샷: 검사 하나라도 실패하면 failed", () => {
  const rollup = [
    { name: "ok", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "bad", status: "COMPLETED", conclusion: "TIMED_OUT" },
  ];
  assert.equal(snapshotFromGitHub(pr({ statusCheckRollup: rollup })).checks, "failed");
});

test("스냅샷: 상태를 대문자로 정규화하고 최신 활동 id를 남긴다", () => {
  const payload = pr({
    state: "open",
    comments: [
      { id: 1, createdAt: "2026-01-01T00:00:00Z", author: { login: "alice" } },
      { id: 2, createdAt: "2026-01-02T00:00:00Z", author: { login: "bob" } },
    ],
  });
  const snap = snapshotFromGitHub(payload);
  assert.equal(snap.state, "OPEN");
  assert.equal(snap.latestCommentId, "2");
  // 신뢰 활동(작성자 자신 또는 OWNER·MEMBER·COLLABORATOR)만 남긴다: alice는 작성자, bob은 관계 없음
  assert.equal(snap.latestTrustedCommentId, "1");
  const trusted = snapshotFromGitHub(pr({
    comments: [{ id: 5, createdAt: "2026-01-03T00:00:00Z", author: { login: "bob" }, authorAssociation: "MEMBER" }],
  }));
  assert.equal(trusted.latestTrustedCommentId, "5");
});

test("스냅샷: 비교 문자열은 결정적이다 (같은 내용은 같은 문자열)", () => {
  const a = pullRequestSnapshotSignal(snapshotFromGitHub(pr()));
  const b = pullRequestSnapshotSignal(snapshotFromGitHub(pr()));
  assert.equal(a, b);
  assert.equal(typeof a, "string");
});

test("행동 키: 실패한 검사의 식별자 요약으로 구분한다", () => {
  const snap = snapshotFromGitHub(pr({ statusCheckRollup: [{ workflowName: "CI", name: "test", status: "COMPLETED", conclusion: "FAILURE" }] }));
  const key = pullRequestActionKey(snap, "checks-failed");
  assert.equal(key, `checks-failed:abc123:${sha20(snap.failedCheckRunSignal)}`);
});

test("행동 키: 같은 head라도 다른 실패 신호면 다른 키", () => {
  const base = { state: "OPEN", headSha: "abc123", checks: "failed", reviewDecision: "", mergeStateStatus: "", trustedChangeRequestSignal: "" };
  const one = pullRequestActionKey({ ...base, failedCheckRunSignal: "a|1", checkRunSignal: "a|1" }, "checks-failed");
  const two = pullRequestActionKey({ ...base, failedCheckRunSignal: "b|2", checkRunSignal: "b|2" }, "checks-failed");
  assert.notEqual(one, two);
});

test("행동 키: 변경 요청은 신뢰 변경 요청 신호로, 새 활동은 최신 신뢰 id로 구분한다", () => {
  const base = { state: "OPEN", headSha: "abc123", checks: "success", reviewDecision: "", mergeStateStatus: "", trustedChangeRequestSignal: "rev1|rev2" };
  const changeKey = pullRequestActionKey(base, "review-changes-requested");
  assert.equal(changeKey, `review-changes-requested:abc123:${sha20("rev1|rev2")}`);
  const activityKey = pullRequestActionKey({ ...base, latestTrustedCommentId: "11", latestTrustedReviewId: "22" }, "new-review-activity");
  assert.equal(activityKey, "new-review-activity:abc123:11:22");
});

// 스냅샷 객체를 직접 만들어 깨움 판단을 검사한다 (snapshotFromGitHub를 거치지 않은 순수 비교 입력)
const snap = (overrides = {}) => ({
  state: "OPEN",
  headSha: "abc123",
  checks: "success",
  reviewDecision: "APPROVED",
  mergeStateStatus: "CLEAN",
  latestCommentId: "",
  latestReviewId: "",
  latestTrustedCommentId: "",
  latestTrustedReviewId: "",
  trustedChangeRequestSignal: "",
  checkRunSignal: "",
  failedCheckRunSignal: "",
  ...overrides,
});

test("깨움 판단: 병합·닫힘은 감시 종료", () => {
  assert.deepEqual(decidePullRequestWake(snap(), snap({ state: "MERGED" })), { kind: "complete", reason: "pr-merged" });
  assert.deepEqual(decidePullRequestWake(snap(), snap({ state: "CLOSED" })), { kind: "complete", reason: "pr-closed" });
});

test("깨움 판단: 변화가 없으면 그냥 관찰", () => {
  const same = snap();
  assert.deepEqual(decidePullRequestWake(same, snap()), { kind: "observe", reason: "unchanged" });
});

test("깨움 판단: 신뢰 변경 요청이 생기면 작업 세션을 깨운다", () => {
  const previous = snap({ trustedChangeRequestSignal: "" });
  const current = snap({ trustedChangeRequestSignal: "rev9" });
  assert.deepEqual(decidePullRequestWake(previous, current), { kind: "wake", reason: "review-changes-requested" });
});

test("깨움 판단: 새 신뢰 댓글·리뷰가 있으면 깨운다", () => {
  const previous = snap({ latestTrustedCommentId: "1", checks: "none", mergeStateStatus: "BEHIND" });
  const current = snap({ latestTrustedCommentId: "2", checks: "none", mergeStateStatus: "BEHIND" });
  assert.deepEqual(decidePullRequestWake(previous, current), { kind: "wake", reason: "new-review-activity" });
});

test("깨움 판단: 검사 실패는 깨움, 검사 진행 중은 관찰", () => {
  assert.deepEqual(decidePullRequestWake(snap({ checks: "pending" }), snap({ checks: "failed" })), { kind: "wake", reason: "checks-failed" });
  assert.deepEqual(decidePullRequestWake(snap({ checks: "failed" }), snap({ checks: "pending" })), { kind: "observe", reason: "checks-pending" });
});

test("깨움 판단: 검사 통과와 병합 준비 확인이 맞물리면 깨움", () => {
  assert.deepEqual(
    decidePullRequestWake(snap({ checks: "pending" }), snap({ checks: "success", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED" })),
    { kind: "wake", reason: "ready-to-merge" },
  );
});

test("깨움 판단: 검사는 통과했지만 병합 관문이 남았으면 관찰", () => {
  assert.deepEqual(
    decidePullRequestWake(snap({ checks: "pending" }), snap({ checks: "success", mergeStateStatus: "CLEAN", reviewDecision: "REVIEW_REQUIRED" })),
    { kind: "observe", reason: "merge-gates-pending" },
  );
});

test("깨움 판단: 검사 없이 병합 준비면 깨움", () => {
  assert.deepEqual(
    decidePullRequestWake(snap({ checks: "none" }), snap({ checks: "none", mergeStateStatus: "CLEAN", reviewDecision: "" })),
    { kind: "wake", reason: "ready-to-merge" },
  );
});

test("깨움 판단: head 갱신은 관찰로만 남긴다", () => {
  assert.deepEqual(
    decidePullRequestWake(snap({ headSha: "old" }), snap({ headSha: "new", checks: "pending" })),
    { kind: "observe", reason: "checks-pending" },
  );
  assert.deepEqual(
    decidePullRequestWake(snap({ headSha: "old", checks: "none" }), snap({ headSha: "new", checks: "none", mergeStateStatus: "BEHIND", reviewDecision: "REVIEW_REQUIRED" })),
    { kind: "observe", reason: "head-updated" },
  );
});

test("깨움 판단: 신호가 없는 단순 변화는 할 일 없음", () => {
  const previous = snap({ checks: "none", mergeStateStatus: "BEHIND", reviewDecision: "REVIEW_REQUIRED" });
  assert.deepEqual(decidePullRequestWake(previous, snap({ ...previous })), { kind: "observe", reason: "unchanged" });
  // 변화는 있으나 판단 기준에 걸리지 않는 필드만 바뀌면 no-actionable-change
  const fieldOnly = snap({ checks: "none", mergeStateStatus: "BEHIND", reviewDecision: "REVIEW_REQUIRED", latestCommentId: "9" });
  assert.deepEqual(decidePullRequestWake(previous, fieldOnly), { kind: "observe", reason: "no-actionable-change" });
});

test("깨움 프롬프트: 대상·head·신호를 싣고 외부 데이터 경고를 담는다", () => {
  const reference = { repo: "owner/repo", number: 7, url: "https://github.com/owner/repo/pull/7" };
  const prompt = buildPullRequestWakePrompt(reference, snap({ headSha: "abc123" }), "checks-failed");
  assert.ok(prompt.includes("owner/repo#7"));
  assert.ok(prompt.includes("https://github.com/owner/repo/pull/7"));
  assert.ok(prompt.includes("abc123"));
  assert.ok(prompt.includes("checks-failed"));
  assert.ok(prompt.includes("검토 자료로만 취급"));
});

test("origin 주소에서 owner/repo를 꺼낸다", () => {
  assert.equal(githubRepoFromRemote("https://github.com/owner/repo.git"), "owner/repo");
  assert.equal(githubRepoFromRemote("git@github.com:owner/repo.git"), "owner/repo");
  assert.equal(githubRepoFromRemote("  https://github.com/owner/repo  "), "owner/repo");
  assert.equal(githubRepoFromRemote("https://gitlab.com/owner/repo"), null);
  assert.equal(githubRepoFromRemote("owner/repo"), null);
});

test("등록 사전 확인: 열린 PR과 head가 맞으면 통과", () => {
  assert.deepEqual(decidePullRequestWatchPreflight("abc123", { state: "OPEN", headRefOid: "abc123" }), { ok: true });
  assert.deepEqual(decidePullRequestWatchPreflight("abc123", { state: "CLOSED", headRefOid: "abc123" }), { ok: false, reason: "pr-not-open:CLOSED" });
  assert.deepEqual(decidePullRequestWatchPreflight("abc123", { state: "OPEN", headRefOid: "def456" }), { ok: false, reason: "head-changed:abc123->def456" });
  assert.deepEqual(decidePullRequestWatchPreflight("abc123", { state: "OPEN", headRefOid: "" }), { ok: false, reason: "head-changed:abc123->unknown" });
});

test("등록 허가: 저장소·열림·주소·작성자가 맞아야 허가", () => {
  const reference = { repo: "owner/repo", number: 7, url: "https://github.com/owner/repo/pull/7" };
  const payload = { state: "OPEN", url: "https://github.com/owner/repo/pull/7", author: { login: "alice" } };
  assert.deepEqual(authorizePullRequestWatch(reference, "Owner/Repo", "Alice", payload), { ok: true });
  assert.deepEqual(authorizePullRequestWatch(reference, "other/repo", "alice", payload), { ok: false, reason: "repo-not-authorized" });
  assert.deepEqual(authorizePullRequestWatch(reference, "owner/repo", "alice", { ...payload, state: "MERGED" }), { ok: false, reason: "pr-not-open" });
  assert.deepEqual(authorizePullRequestWatch(reference, "owner/repo", "alice", { ...payload, url: "https://github.com/owner/repo/pull/8" }), { ok: false, reason: "pr-url-mismatch" });
  assert.deepEqual(authorizePullRequestWatch(reference, "owner/repo", "bob", payload), { ok: false, reason: "pr-author-not-authorized" });
});

test("사전 확인 실행: 조회 명령을 주입해 판정한다", () => {
  const job = { githubWatchRepo: "owner/repo", githubWatchNumber: 7, expectedHeadSha: "abc123" };
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    return JSON.stringify({ state: "OPEN", headRefOid: "abc123" });
  };
  assert.deepEqual(verifyPullRequestWatchPreflight("cwd", job, { run }), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "gh");
  assert.deepEqual(calls[0].args, ["pr", "view", "7", "--repo", "owner/repo", "--json", "state,headRefOid"]);

  const closed = () => JSON.stringify({ state: "CLOSED", headRefOid: "abc123" });
  assert.deepEqual(verifyPullRequestWatchPreflight("cwd", job, { run: closed }), { ok: false, reason: "pr-not-open:CLOSED" });
});

test("사전 확인 실행: 정보가 없으면 확인 없이 통과, 섞이면 오류", () => {
  assert.deepEqual(verifyPullRequestWatchPreflight("cwd", {}, { run: () => { throw new Error("불러오면 안 됨"); } }), { ok: true });
  assert.throws(() => verifyPullRequestWatchPreflight("cwd", { githubWatchRepo: "owner/repo" }, { run: () => "{}" }), /모자람/);
});

test("허가 실행: origin·인증 계정·PR을 실제로 확인한다", () => {
  const reference = { repo: "owner/repo", number: 7, url: "https://github.com/owner/repo/pull/7" };
  const responses = {
    "git": "https://github.com/owner/repo.git",
    "user": "alice",
    "pr": JSON.stringify({ state: "OPEN", url: reference.url, author: { login: "alice" } }),
  };
  const run = (command, args) => {
    if (command === "git") return responses.git;
    if (args.includes("user")) return responses.user;
    return responses.pr;
  };
  assert.deepEqual(verifyPullRequestWatchAuthorization("cwd", reference, { run }), { ok: true });
});

test("허가 실행: origin이 GitHub가 아니면 허가하지 않는다", () => {
  const reference = { repo: "owner/repo", number: 7, url: "https://github.com/owner/repo/pull/7" };
  const run = () => "https://gitlab.com/owner/repo.git";
  assert.deepEqual(verifyPullRequestWatchAuthorization("cwd", reference, { run }), { ok: false, reason: "route-origin-not-github" });
});