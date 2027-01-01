// GitLab MR 감시 메커니즘 단위 시험: 디스코드·네트워크·glab 없이 순수 함수만 확인한다
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  parseMergeRequestWatchMarkers,
  watchMarkersForSuccessfulExecution,
  snapshotFromGitLab,
  mergeRequestSnapshotSignal,
  mergeRequestActionKey,
  decideMergeRequestWake,
  buildMergeRequestWakePrompt,
  gitlabRepoFromRemote,
  decideMergeRequestWatchPreflight,
  authorizeMergeRequestWatch,
  verifyMergeRequestWatchPreflight,
  verifyMergeRequestWatchAuthorization,
  gitLabApi,
  fetchMergeRequest,
} from "../gitlab-watch.js";

// GitLab MR 조회 본문을 흉내내는 기본값: 열린 MR, 기본 head, 파이프라인·답글·승인 없음
const mr = (overrides = {}) => ({
  author: { username: "alice" },
  state: "opened",
  sha: "abc123",
  head_pipeline: null,
  discussions: [],
  approved_by: [],
  reviewers: [],
  work_in_progress: false,
  detailed_merge_status: "unchecked",
  merge_status: "unchecked",
  ...overrides,
});

const sha20 = (value) => createHash("sha256").update(value).digest("hex").slice(0, 20);

// ── 감시 마커 ─────────────────────────────────────────────────────
test("MR 감시 마커: 끝의 마커를 떼고 참조 목록을 모은다", () => {
  const text = "작업을 끝냈다.\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/8\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.deepEqual(parsed.references, [
    { repo: "group/project", number: 7, url: "https://gitlab.com/group/project/-/merge_requests/7" },
    { repo: "group/project", number: 8, url: "https://gitlab.com/group/project/-/merge_requests/8" },
  ]);
  assert.equal(parsed.cleanText, "작업을 끝냈다.");
});

test("MR 감시 마커: 여러 단계 그룹 경로도 인정한다", () => {
  const text = "끝.\nMR_WATCH: https://gitlab.com/group/sub/deep/-/merge_requests/12\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.deepEqual(parsed.references, [
    { repo: "group/sub/deep", number: 12, url: "https://gitlab.com/group/sub/deep/-/merge_requests/12" },
  ]);
  assert.equal(parsed.cleanText, "끝.");
});

test("MR 감시 마커: 뒤쪽 빈 줄은 건너뛰고 인정한다", () => {
  const text = "끝.\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/9\n\n\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.equal(parsed.references.length, 1);
  assert.equal(parsed.cleanText, "끝.");
});

test("MR 감시 마커: 마커가 없는 출력은 그대로 둔다", () => {
  const text = "작업 결과만 있다.\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("MR 감시 마커: 본문 중간에 있으면 인정하지 않는다 (끝 줄 마커만 유효)", () => {
  const text = "MR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\n이 줄은 마커가 아니다.\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("MR 감시 마커: 코드 블록 안의 마커는 예시로 보고 인정하지 않는다", () => {
  const text = "설명:\n```\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\n```\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("MR 감시 마커: 끝 블록 밖의 어긋난 마커는 본문으로 남긴다", () => {
  const text = "끝.\nMR_WATCH: https://gitlab.example.com/group/project/-/merge_requests/7\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/8\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  // example.com 줄은 끝 블록 밖(유효 마커가 아님)이라 인정되지 않고 본문에 남는다
  assert.equal(parsed.references.length, 1);
  assert.equal(parsed.cleanText, "끝.\nMR_WATCH: https://gitlab.example.com/group/project/-/merge_requests/7");
});

test("MR 감시 마커: 중복 참조는 하나로 합친다", () => {
  const text = "끝.\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.equal(parsed.references.length, 1);
  assert.equal(parsed.cleanText, "끝.");
});

test("MR 감시 마커: 마커만 있는 출력은 본문이 없어 참조를 인정하지 않는다", () => {
  const text = "MR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\n";
  const parsed = parseMergeRequestWatchMarkers(text);
  assert.equal(parsed.cleanText, text);
  assert.deepEqual(parsed.references, []);
});

test("성공한 작업 출력에서만 마커를 떼낸다", () => {
  const text = "끝.\nMR_WATCH: https://gitlab.com/group/project/-/merge_requests/7\n";
  const ok = watchMarkersForSuccessfulExecution({ ok: true, result: text });
  assert.equal(ok.references.length, 1);
  assert.equal(ok.cleanText, "끝.");
  const bad = watchMarkersForSuccessfulExecution({ ok: false, result: text });
  assert.equal(bad.cleanText, text);
  assert.deepEqual(bad.references, []);
});

// ── 상태 스냅샷 ───────────────────────────────────────────────────
// 깨움 판단 시험용 기본 스냅샷: 변화 없음, 검사 없음, 검토 필요, 병합 불가
const snap = (overrides = {}) => ({
  state: "OPENED",
  headSha: "abc123",
  checks: "none",
  reviewDecision: "REVIEW_REQUIRED",
  mergeStateStatus: "UNCLEAN",
  draft: false,
  latestCommentId: "",
  latestReviewId: "",
  latestTrustedCommentId: "",
  latestTrustedReviewId: "",
  trustedChangeRequestSignal: "",
  checkRunSignal: "",
  failedCheckRunSignal: "",
  ...overrides,
});

test("스냅샷: head 파이프라인을 none·pending·failed·success로 요약한다", () => {
  assert.equal(snapshotFromGitLab(mr()).checks, "none");
  for (const status of ["running", "pending", "waiting_for_resource", "manual", "blocked", "알수없는_상태"]) {
    assert.equal(snapshotFromGitLab(mr({ head_pipeline: { id: 1, status } })).checks, "pending", status);
  }
  assert.equal(snapshotFromGitLab(mr({ head_pipeline: { id: 1, status: "failed" } })).checks, "failed");
  assert.equal(snapshotFromGitLab(mr({ head_pipeline: { id: 1, status: "canceled" } })).checks, "failed");
  assert.equal(snapshotFromGitLab(mr({ head_pipeline: { id: 1, status: "success" } })).checks, "success");
  // skipped는 요약에 영향 주지 않는다: skipped만 있으면 파이프라인이 없는 것과 같다
  assert.equal(snapshotFromGitLab(mr({ head_pipeline: { id: 1, status: "skipped" } })).checks, "none");
});

test("스냅샷: 상태를 대문자로 정규화하고 최신 활동 id를 남긴다", () => {
  const payload = mr({
    state: "opened",
    discussions: [
      { id: "d1", notes: [
        { id: 1, created_at: "2026-01-01T00:00:00Z", author: { username: "alice" } },
        { id: 2, created_at: "2026-01-02T00:00:00Z", author: { username: "bob" } },
      ] },
    ],
  });
  const snapshot = snapshotFromGitLab(payload);
  assert.equal(snapshot.state, "OPENED");
  assert.equal(snapshot.latestCommentId, "2");
  // 신뢰 활동(작성자 또는 명시적 리뷰어·승인자)만 남긴다: alice는 작성자, bob은 관계 없음
  assert.equal(snapshot.latestTrustedCommentId, "1");
  const trusted = snapshotFromGitLab(mr({
    reviewers: [{ username: "bob" }],
    discussions: [
      { id: "d1", notes: [
        { id: 5, created_at: "2026-01-03T00:00:00Z", author: { username: "bob" } },
      ] },
    ],
  }));
  assert.equal(trusted.latestTrustedCommentId, "5");
});

test("스냅샷: 검토 판정과 병합 상태를 계산한다", () => {
  // 승인자가 있으면 APPROVED; 병합 상태는 병합 상태 필드로만 결정된다
  const approved = snapshotFromGitLab(mr({ approved_by: [{ user: { username: "bob" } }] }));
  assert.equal(approved.reviewDecision, "APPROVED");
  assert.equal(approved.mergeStateStatus, "UNCLEAN"); // 병합 상태 필드는 unchecked
  assert.equal(approved.latestReviewId, "bob");
  assert.equal(approved.latestTrustedReviewId, "bob");
  // 병합 가능 상태면 APPROVED·CLEAN (detailed_merge_status 기준)
  const mergeable = snapshotFromGitLab(mr({ detailed_merge_status: "mergeable" }));
  assert.equal(mergeable.reviewDecision, "APPROVED");
  assert.equal(mergeable.mergeStateStatus, "CLEAN");
  // merge_status: can_be_merged도 병합 가능으로 본다
  const canBeMerged = snapshotFromGitLab(mr({ merge_status: "can_be_merged" }));
  assert.equal(canBeMerged.reviewDecision, "APPROVED");
  assert.equal(canBeMerged.mergeStateStatus, "CLEAN");
  // 그 외에는 검토 필요·병합 불가
  const plain = snapshotFromGitLab(mr());
  assert.equal(plain.reviewDecision, "REVIEW_REQUIRED");
  assert.equal(plain.mergeStateStatus, "UNCLEAN");
});

test("스냅샷: 신뢰 변경 요청 스레드를 모은다", () => {
  const note = (id, username, at, resolved = false) => ({ id, created_at: at, resolved, author: { username } });
  // 열린 스레드에 작성자 아닌 신뢰된 사람(리뷰어)의 답글이 마지막이면 변경 요청
  const open = snapshotFromGitLab(mr({
    reviewers: [{ username: "bob" }],
    discussions: [
      { id: "d1", notes: [note(1, "alice", "2026-01-01T00:00:00Z"), note(2, "bob", "2026-01-02T00:00:00Z")] },
    ],
  }));
  assert.equal(open.trustedChangeRequestSignal, "d1");
  // 작성자가 마지막에 답하면 끝난 것으로 본다
  const replied = snapshotFromGitLab(mr({
    reviewers: [{ username: "bob" }],
    discussions: [
      { id: "d1", notes: [note(1, "bob", "2026-01-01T00:00:00Z"), note(2, "alice", "2026-01-02T00:00:00Z")] },
    ],
  }));
  assert.equal(replied.trustedChangeRequestSignal, "");
  // 스레드가 전부 풀리면 끝난 것으로 본다
  const resolved = snapshotFromGitLab(mr({
    reviewers: [{ username: "bob" }],
    discussions: [
      { id: "d1", notes: [note(1, "bob", "2026-01-01T00:00:00Z", true), note(2, "bob", "2026-01-02T00:00:00Z", true)] },
    ],
  }));
  assert.equal(resolved.trustedChangeRequestSignal, "");
});

test("스냅샷: 비교 문자열은 결정적이다 (같은 내용은 같은 문자열)", () => {
  const a = mergeRequestSnapshotSignal(snapshotFromGitLab(mr()));
  const b = mergeRequestSnapshotSignal(snapshotFromGitLab(mr()));
  assert.equal(a, b);
  assert.notEqual(a, mergeRequestSnapshotSignal(snapshotFromGitLab(mr({ sha: "def456" }))));
});

// ── 깨움 판단 ─────────────────────────────────────────────────────
test("깨움 판단: 병합·닫힘은 감시를 끝낸다", () => {
  assert.deepEqual(
    decideMergeRequestWake(snap(), snap({ state: "MERGED" })),
    { kind: "complete", reason: "mr-merged" },
  );
  assert.deepEqual(
    decideMergeRequestWake(snap(), snap({ state: "CLOSED" })),
    { kind: "complete", reason: "mr-closed" },
  );
});

test("깨움 판단: 변화 없으면 그냥 관찰한다", () => {
  assert.deepEqual(decideMergeRequestWake(snap(), snap()), { kind: "observe", reason: "unchanged" });
});

test("깨움 판단: 신뢰 변경 요청이 생기면 깨운다", () => {
  assert.deepEqual(
    decideMergeRequestWake(snap(), snap({ trustedChangeRequestSignal: "d1" })),
    { kind: "wake", reason: "review-changes-requested" },
  );
  // 다른 스레드로 바뀌어도 깨운다, 같은 신호면 변화 없음
  assert.deepEqual(
    decideMergeRequestWake(snap({ trustedChangeRequestSignal: "d1" }), snap({ trustedChangeRequestSignal: "d2" })),
    { kind: "wake", reason: "review-changes-requested" },
  );
  assert.deepEqual(
    decideMergeRequestWake(snap({ trustedChangeRequestSignal: "d1" }), snap({ trustedChangeRequestSignal: "d1" })),
    { kind: "observe", reason: "unchanged" },
  );
});

test("깨움 판단: 새 신뢰 활동(답글·승인)이 있으면 깨운다", () => {
  assert.deepEqual(
    decideMergeRequestWake(snap(), snap({ latestTrustedCommentId: "9" })),
    { kind: "wake", reason: "new-review-activity" },
  );
  assert.deepEqual(
    decideMergeRequestWake(snap({ latestTrustedCommentId: "9" }), snap({ latestTrustedCommentId: "9", latestTrustedReviewId: "bob" })),
    { kind: "wake", reason: "new-review-activity" },
  );
});

test("깨움 판단: 파이프라인 실패는 깨운다", () => {
  assert.deepEqual(
    decideMergeRequestWake(snap({ checks: "none" }), snap({ checks: "failed" })),
    { kind: "wake", reason: "checks-failed" },
  );
});

test("깨움 판단: 파이프라인 통과 후 병합 게이트가 열렸으면 깨운다", () => {
  const open = snap({ checks: "success", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED" });
  assert.deepEqual(
    decideMergeRequestWake(snap({ checks: "pending" }), open),
    { kind: "wake", reason: "ready-to-merge" },
  );
  // 통과했으나 검토가 막거나 초안이면 게이트가 안 열린다: 관찰만
  const gated = snap({ checks: "success", mergeStateStatus: "UNCLEAN", reviewDecision: "REVIEW_REQUIRED" });
  assert.deepEqual(
    decideMergeRequestWake(snap({ checks: "pending" }), gated),
    { kind: "observe", reason: "merge-gates-pending" },
  );
  const draft = snap({ checks: "success", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", draft: true });
  assert.deepEqual(
    decideMergeRequestWake(snap({ checks: "pending" }), draft),
    { kind: "observe", reason: "merge-gates-pending" },
  );
});

test("깨움 판단: 파이프라인이 없는데 병합 게이트가 열렸으면 깨운다", () => {
  assert.deepEqual(
    decideMergeRequestWake(snap(), snap({ checks: "none", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED" })),
    { kind: "wake", reason: "ready-to-merge" },
  );
});

test("깨움 판단: head 갱신은 관찰로만 남긴다", () => {
  assert.deepEqual(
    decideMergeRequestWake(snap({ headSha: "old" }), snap({ headSha: "new", checks: "pending" })),
    { kind: "observe", reason: "checks-pending" },
  );
  assert.deepEqual(
    decideMergeRequestWake(snap({ headSha: "old", checks: "none" }), snap({ headSha: "new", checks: "none" })),
    { kind: "observe", reason: "head-updated" },
  );
});

test("깨움 판단: 신호가 없는 단순 변화는 할 일 없음", () => {
  const previous = snap({ checks: "none" });
  assert.deepEqual(decideMergeRequestWake(previous, snap({ ...previous })), { kind: "observe", reason: "unchanged" });
  // 변화는 있으나 판단 기준에 걸리지 않는 필드만 바뀌면 no-actionable-change
  const fieldOnly = snap({ checks: "none", latestCommentId: "9" });
  assert.deepEqual(decideMergeRequestWake(previous, fieldOnly), { kind: "observe", reason: "no-actionable-change" });
});

// ── 행동 키 ───────────────────────────────────────────────────────
test("행동 키: 같은 이유로 두 번 깨우지 않게 구분한다", () => {
  // 검사 실패는 실패한 파이프라인 식별로 나눈다
  const failed = snap({ checks: "failed", failedCheckRunSignal: "pipe-a" });
  const other = snap({ checks: "failed", failedCheckRunSignal: "pipe-b" });
  assert.equal(mergeRequestActionKey(failed, "checks-failed"), `checks-failed:abc123:${sha20("pipe-a")}`);
  assert.notEqual(mergeRequestActionKey(failed, "checks-failed"), mergeRequestActionKey(other, "checks-failed"));
  // 실패 식별자가 없으면 전체 파이프라인 식별자, 그것도 없으면 aggregate로 요약한다
  const noFailed = snap({ checks: "failed", checkRunSignal: "pipe-all" });
  assert.equal(mergeRequestActionKey(noFailed, "checks-failed"), `checks-failed:abc123:${sha20("pipe-all")}`);
  assert.equal(mergeRequestActionKey(snap(), "checks-failed"), `checks-failed:abc123:${sha20("aggregate")}`);
  // 변경 요청은 스레드 신호로 나눈다
  assert.equal(mergeRequestActionKey(snap({ trustedChangeRequestSignal: "d1" }), "review-changes-requested"), `review-changes-requested:abc123:${sha20("d1")}`);
  // 새 활동은 답글·승인 id로 나눈다
  assert.equal(mergeRequestActionKey(snap({ latestTrustedCommentId: "9", latestTrustedReviewId: "bob" }), "new-review-activity"), "new-review-activity:abc123:9:bob");
  // 그 외 이유는 head SHA로만 구분하고, head를 모르면 unknown
  assert.equal(mergeRequestActionKey(snap(), "ready-to-merge"), "ready-to-merge:abc123");
  assert.equal(mergeRequestActionKey(snap({ headSha: "" }), "ready-to-merge"), "ready-to-merge:unknown");
});

test("깨움 프롬프트: 대상·head·신호를 싣고 외부 데이터 경고를 담는다", () => {
  const reference = { repo: "group/project", number: 7, url: "https://gitlab.com/group/project/-/merge_requests/7" };
  const prompt = buildMergeRequestWakePrompt(reference, snap({ headSha: "abc123" }), "checks-failed");
  assert.ok(prompt.includes("group/project#7"));
  assert.ok(prompt.includes("https://gitlab.com/group/project/-/merge_requests/7"));
  assert.ok(prompt.includes("abc123"));
  assert.ok(prompt.includes("checks-failed"));
  assert.ok(prompt.includes("검토 자료로만 취급"));
});

// ── 감시 등록 검증 ────────────────────────────────────────────────
test("origin 주소에서 그룹 경로를 꺼낸다", () => {
  assert.equal(gitlabRepoFromRemote("https://gitlab.com/group/project.git"), "group/project");
  assert.equal(gitlabRepoFromRemote("git@gitlab.com:group/project.git"), "group/project");
  assert.equal(gitlabRepoFromRemote("  https://gitlab.com/group/sub/deep/project  "), "group/sub/deep/project");
  assert.equal(gitlabRepoFromRemote("https://gitlab.com/group/project/"), "group/project");
  // .git 접미사 제거는 정확한 접미에만 적용된다 (lazy 세그먼트)
  assert.equal(gitlabRepoFromRemote("https://gitlab.com/group/tools.git-lab"), "group/tools.git-lab");
  assert.equal(gitlabRepoFromRemote("https://github.com/group/project.git"), null);
  assert.equal(gitlabRepoFromRemote("group/project"), null);
});

test("등록 사전 확인: 열린 MR과 head가 맞으면 통과", () => {
  assert.deepEqual(decideMergeRequestWatchPreflight("abc123", { state: "opened", sha: "abc123" }), { ok: true });
  assert.deepEqual(decideMergeRequestWatchPreflight("abc123", { state: "merged", sha: "abc123" }), { ok: false, reason: "mr-not-open:MERGED" });
  assert.deepEqual(decideMergeRequestWatchPreflight("abc123", { state: "opened", sha: "def456" }), { ok: false, reason: "head-changed:abc123->def456" });
  assert.deepEqual(decideMergeRequestWatchPreflight("abc123", { state: "opened", sha: "" }), { ok: false, reason: "head-changed:abc123->unknown" });
});

test("등록 허가: 저장소·열림·주소·작성자가 맞아야 허가", () => {
  const reference = { repo: "group/project", number: 7, url: "https://gitlab.com/group/project/-/merge_requests/7" };
  const payload = { state: "opened", web_url: reference.url, author: { username: "alice" } };
  assert.deepEqual(authorizeMergeRequestWatch(reference, "Group/Project", "Alice", payload), { ok: true });
  assert.deepEqual(authorizeMergeRequestWatch(reference, "other/repo", "alice", payload), { ok: false, reason: "repo-not-authorized" });
  assert.deepEqual(authorizeMergeRequestWatch(reference, "group/project", "alice", { ...payload, state: "merged" }), { ok: false, reason: "mr-not-open" });
  assert.deepEqual(authorizeMergeRequestWatch(reference, "group/project", "alice", { ...payload, web_url: "https://gitlab.com/group/project/-/merge_requests/8" }), { ok: false, reason: "mr-url-mismatch" });
  assert.deepEqual(authorizeMergeRequestWatch(reference, "group/project", "bob", payload), { ok: false, reason: "mr-author-not-authorized" });
});

test("사전 확인 실행: 조회 명령을 주입해 판정한다", async () => {
  const job = { gitlabWatchRepo: "group/project", gitlabWatchNumber: 7, expectedHeadSha: "abc123" };
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    return JSON.stringify({ state: "opened", sha: "abc123" });
  };
  assert.deepEqual(await verifyMergeRequestWatchPreflight("cwd", job, { run }), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "glab");
  assert.deepEqual(calls[0].args, ["api", "projects/group%2Fproject/merge_requests/7"]);

  const closed = () => JSON.stringify({ state: "merged", sha: "abc123" });
  assert.deepEqual(await verifyMergeRequestWatchPreflight("cwd", job, { run: closed }), { ok: false, reason: "mr-not-open:MERGED" });
});

test("사전 확인 실행: 정보가 없으면 확인 없이 통과, 섞이면 오류", async () => {
  const noCalls = () => { throw new Error("불러오면 안 됨"); };
  assert.deepEqual(await verifyMergeRequestWatchPreflight("cwd", {}, { run: noCalls }), { ok: true });
  await assert.rejects(
    () => verifyMergeRequestWatchPreflight("cwd", { gitlabWatchRepo: "group/project" }, { run: () => "{}" }),
    /모자람/,
  );
});

test("허가 실행: origin·인증 계정·MR을 실제로 확인한다", async () => {
  const reference = { repo: "group/project", number: 7, url: "https://gitlab.com/group/project/-/merge_requests/7" };
  const run = (command, args) => {
    if (command === "git") return "https://gitlab.com/group/project.git";
    if (args[1] === "user") return JSON.stringify({ username: "alice" });
    return JSON.stringify({ state: "opened", web_url: reference.url, author: { username: "alice" } });
  };
  assert.deepEqual(await verifyMergeRequestWatchAuthorization("cwd", reference, { run }), { ok: true });
});

test("허가 실행: origin이 GitLab이 아니면 허가하지 않는다", async () => {
  const reference = { repo: "group/project", number: 7, url: "https://gitlab.com/group/project/-/merge_requests/7" };
  const run = () => "https://github.com/group/project.git";
  assert.deepEqual(await verifyMergeRequestWatchAuthorization("cwd", reference, { run }), { ok: false, reason: "route-origin-not-gitlab" });
});

// ── 조회 경로 ─────────────────────────────────────────────────────
test("gitLabApi: glab을 우선 시도하고 JSON 응답을 받는다", async () => {
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    return '{"username":"alice"}';
  };
  const fetchJson = async () => { throw new Error("REST는 불러오면 안 됨"); };
  const result = await gitLabApi("user", { run, fetchJson });
  assert.deepEqual(result, { username: "alice" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "glab");
  assert.deepEqual(calls[0].args, ["api", "user"]);
});

test("gitLabApi: glab이 없을 때만(ENOENT) REST 대체 경로를 쓴다", async () => {
  const enoent = () => { throw Object.assign(new Error("spawn glab ENOENT"), { code: "ENOENT" }); };
  const seen = [];
  const fetchJson = async (url, token) => {
    seen.push({ url, token });
    return { ok: true };
  };
  const result = await gitLabApi("projects/group%2Fproject/merge_requests/7", {
    run: enoent, fetchJson, host: "https://gitlab.example", token: "tok-123",
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(seen, [{ url: "https://gitlab.example/api/v4/projects/group%2Fproject/merge_requests/7", token: "tok-123" }]);
});

test("gitLabApi: glab이 있는데 실패한 것은 그대로 던진다 (조용한 대체 금지)", async () => {
  const failure = () => { throw new Error("glab 설정 오류"); };
  const fetchJson = async () => { throw new Error("REST는 불러오면 안 됨"); };
  await assert.rejects(() => gitLabApi("user", { run: failure, fetchJson }), /설정 오류/);
});

test("gitLabApi: glab도 토큰도 없으면 오류", async () => {
  const enoent = () => { throw Object.assign(new Error("spawn glab ENOENT"), { code: "ENOENT" }); };
  const fetchJson = async () => { throw new Error("REST는 불러오면 안 됨"); };
  await assert.rejects(() => gitLabApi("user", { run: enoent, fetchJson, token: "" }), /수단이 없다/);
});

test("fetchMergeRequest: MR 본문·답글·승인자를 조립한다", async () => {
  const responses = {
    "projects/group%2Fproject/merge_requests/7": JSON.stringify({ state: "opened", sha: "abc123" }),
    "projects/group%2Fproject/merge_requests/7/discussions?per_page=100": JSON.stringify([{ id: "d1", notes: [] }]),
    "projects/group%2Fproject/merge_requests/7/approvals": JSON.stringify({ approved_by: [{ user: { username: "bob" } }] }),
  };
  const run = (command, args) => responses[args[1]];
  const payload = await fetchMergeRequest("group/project", 7, { run });
  assert.equal(payload.state, "opened");
  assert.deepEqual(payload.discussions, [{ id: "d1", notes: [] }]);
  assert.deepEqual(payload.approved_by, [{ user: { username: "bob" } }]);
});

test("fetchMergeRequest: 실패한 보조 조회는 빈 값으로 낮춘다", async () => {
  const run = (command, args) => {
    if (args[1].includes("discussions") || args[1].endsWith("/approvals")) throw new Error("보조 조회 실패");
    return JSON.stringify({ state: "opened", sha: "abc123" });
  };
  const payload = await fetchMergeRequest("group/project", 7, { run });
  assert.equal(payload.state, "opened");
  assert.deepEqual(payload.discussions, []);
  assert.deepEqual(payload.approved_by, []);
});