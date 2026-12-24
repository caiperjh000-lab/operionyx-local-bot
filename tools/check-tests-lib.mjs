// 시험 결과표 도구의 판단 부분: node --test가 낸 사건을 세고, 기준선(test/baseline.json)과 비교하고, 결과표 글을 만든다.
// 여기서는 파일을 읽거나 프로그램을 실행하지 않는다 (그 일은 check-tests.mjs가 한다). 설명: docs/testing.md
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEP = " › ";
const FILE_ENTRY = "(파일 전체)";
const isSet = (v) => v !== undefined && v !== null && v !== false;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.length > 0;
// 기준선 파일은 사람이 고칠 수 있다. 모양이 어긋난 곳은 '없는 것'으로 읽는다
// → 목록이 지워지거나 망가지면 확인이 느슨해지는 것이 아니라 더 엄격해진다.
const texts = (v) => (Array.isArray(v) ? v.filter(isText) : []);
const dict = (v) => (isObject(v) ? v : {});
const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);
const idsOf = (byReason) => Object.values(dict(byReason)).flatMap(texts);
const addedIds = (baseline) => (Array.isArray(baseline.added) ? baseline.added : []).flatMap((a) => texts(dict(a).tests));

// 폴더 안에 있는 파일이면 그 폴더에서 본 경로(/로 이어 붙임)를, 아니면 null을 돌려준다.
export function relativeInside(root, file) {
  const rel = path.relative(root, file);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

function toPath(file) {
  if (!isText(file)) return "";
  if (!file.startsWith("file://")) return file;
  // Node.js 버전에 따라, import로 쓴 시험 파일의 위치가 경로가 아닌 주소(file://…)로 온다
  try {
    return fileURLToPath(file);
  } catch {
    return file; // 주소로 읽을 수 없으면 온 그대로 쓴다
  }
}
const relFile = (file, root) => (file ? (relativeInside(root, file) ?? file.split(path.sep).join("/")) : "(파일 모름)");

// Node.js는 시험이 하나도 등록되지 않은 파일을 '그 파일의 경로가 이름인 시험 하나'로 보고한다
// (test 폴더에 둔 도우미 파일, 읽다가 죽은 파일, 중간에 스스로 끝난 파일). 그런 사건이면 그 파일의 경로를 돌려준다.
// 그 이름은 운영체제마다 다르게 생겼으므로(\ 또는 /), 이름표에는 쓰지 않는다.
const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
function fileEntryPath(ev, root) {
  if (!isText(ev.name)) return "";
  const target = path.resolve(root, ev.name);
  const file = toPath(ev.file);
  if (file) return samePath(path.resolve(root, file), target) ? target : "";
  // 파일 위치가 함께 오지 않는 Node.js 버전: 이름이 스크립트 파일의 경로처럼 생겼을 때만
  return path.isAbsolute(ev.name) || /\.[cm]?[jt]s$/i.test(ev.name) ? target : "";
}

// 보고기(check-tests-reporter.mjs)가 적은 사건들 → 시험 하나하나의 결과.
// 시험의 이름표(id)는 "파일 › 시험 이름"이다. 안쪽 시험은 바깥 이름을 앞에 붙이고, 한 파일에 같은 이름이 또 나오면 " #2"를 붙인다.
// 묶음(suite)은 시험으로 세지 않는다 (Node.js가 세는 방식과 같다). 다만 통째로 건너뛰었거나 '할 일'로 표시한 묶음은
// suites에 따로 모은다: 그런 묶음 안의 시험은 하나도 보고되지 않기 때문이다.
// 실패한 묶음도 suiteFailures에 따로 모은다 (실패 종류와 함께). 묶음의 준비·뒷정리가 실패해도 node --test가 0으로 끝나는
// Node.js 버전이 있어서(Node.js 22 등, nodejs/node#62282), 끝난 값에만 기대면 그 실패를 놓친다.
export function classify(events, root) {
  const stacks = new Map(); // 파일 → 지금 열려 있는 이름들 (깊이 순)
  const seen = new Map(); // 이름표 → 나온 횟수
  const tests = [];
  const suites = [];
  const suiteFailures = [];
  const node = {};
  for (const ev of events) {
    if (!isObject(ev)) continue;
    if (ev.e === "diag") {
      // Node.js가 끝에 내는 합계 줄. 여러 번 나오면 마지막 것이 전체 합계다.
      const m = /^(tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(String(ev.message ?? ""));
      if (m) node[m[1]] = Number(m[2]);
      continue;
    }
    if (ev.e !== "start" && ev.e !== "pass" && ev.e !== "fail") continue;
    const entry = ev.e === "start" ? "" : fileEntryPath(ev, root);
    const file = relFile(entry || toPath(ev.file), root);
    const depth = Number.isInteger(ev.nesting) && ev.nesting > 0 ? ev.nesting : 0;
    const name = String(ev.name ?? "");
    if (!stacks.has(file)) stacks.set(file, []);
    const stack = stacks.get(file);
    stack.length = Math.min(stack.length, depth);
    while (stack.length < depth) stack.push("(?)"); // 바깥 시험의 시작을 보지 못했을 때
    stack[depth] = name;
    if (ev.e === "start") continue;
    const names = stack.slice(0, depth + 1);
    stack.length = depth; // 이 시험은 끝났다
    const base = [file, ...(entry ? [FILE_ENTRY] : names)].join(SEP);
    if (ev.kind === "suite") {
      if (isSet(ev.skip) || isSet(ev.todo)) suites.push({ id: base, skip: isSet(ev.skip), todo: isSet(ev.todo) });
      else if (ev.e === "fail") suiteFailures.push({ id: base, failure: ev.failure });
      continue;
    }
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const todo = isSet(ev.todo);
    const skipped = isSet(ev.skip);
    const status = todo ? "todo" : skipped ? "skip" : ev.e === "pass" ? "pass" : "fail";
    const reason = status === "skip" && typeof ev.skip === "string" ? ev.skip.trim() : "";
    const t = { id: n === 1 ? base : `${base} #${n}`, file, name, status, reason };
    if (isSet(ev.expectFailure)) t.expectFailure = true; // '실패 예상' 표시: 실패해도 통과로 보고된다
    if (entry) t.fileEntry = true;
    tests.push(t);
  }
  const count = (s) => tests.filter((t) => t.status === s).length;
  return {
    tests,
    suites,
    suiteFailures,
    counts: { tests: tests.length, pass: count("pass"), fail: count("fail"), skip: count("skip"), todo: count("todo") },
    node: Object.keys(node).length ? node : null,
  };
}

// ── 환경 조건 ─────────────────────────────────────────
// 사유에 when이 붙어 있으면, 그 사유는 아래 조건이 참인 환경에서만 통한다.
// 조건은 여기(코드)에만 있고, 기준선 파일에서는 이름으로 고르기만 한다.
// where = { platform, node, ci, git, gitCheckout, fakeBins }: 어디서 돌렸는지 (check-tests.mjs가 알아낸다). fakeBins: 묶어 둔 가짜 Claude를 받았는지 (FAKE_BIN_DIR)
// 자동 확인(CI)에는 git이 있고 git으로 받은 폴더에서 돌기 때문에, 그런 사유는 자동 확인에서 통하지 않는다.
function nodeBelow(version, major, minor) {
  const m = /^v?(\d+)\.(\d+)\./.exec(String(version ?? ""));
  if (!m) return false;
  return Number(m[1]) < major || (Number(m[1]) === major && Number(m[2]) < minor);
}
const CONDITIONS = {
  "git-missing": (w) => !w.ci && !w.git, // git이 설치되지 않은 개인 PC
  "not-a-git-checkout": (w) => !w.ci && (!w.git || !w.gitCheckout), // 압축 파일로 받은 폴더 (git이 없어도 같은 사유로 건너뛴다)
  "not-ci": (w) => !w.ci, // 자동 확인에서만 도는 시험
  // 가짜 Claude를 실행 파일로 묶을 수 없는 환경. 자동 확인이 묶어 넘겨준 실행에서는 아니다 (묶었는데도 건너뛰었으면 숨기지 않는다)
  "windows-node-below-25.5": (w) => w.platform === "win32" && nodeBelow(w.node, 25, 5) && !w.fakeBins,
};
const holds = (when, where) => Object.hasOwn(CONDITIONS, when) && CONDITIONS[when](where) === true;

// 결과를 기준선과 비교한다. 돌려주는 것은 종류별 문제 목록이고, envSkipped만 문제가 아닌 참고 사항이다.
// 등록된 시험(기준선 시험 tests + 그 뒤 더한 시험 added)은, 건너뛴다고 적혀 있을 때만 건너뛸 수 있다:
//  - 이 운영체제에서 통하는 사유(reasons의 on) → skips.<운영체제>의 그 사유 아래에 적혀 있어야 한다. 목록이 없으면 하나도 적혀 있지 않은 것이다.
//  - 환경 사유(reasons의 when) → 그 조건이 지금 참이고, skips.env의 그 사유 아래에 적혀 있어야 한다.
// 아직 등록하지 않은 새 시험은 사유만 맞으면 된다 (등록할 때 건너뜀 목록에도 함께 적힌다).
export function compare(result, baseline, where) {
  const platform = where.platform;
  const p = {
    missing: [],
    failed: [],
    suiteFailed: [],
    todo: [],
    expectFailure: [],
    suiteSkipped: [],
    emptyFile: [],
    noReason: [],
    unknownReason: [],
    wrongPlatform: [],
    conditionFalse: [],
    newlySkipped: [],
    unexpectedRun: [],
    unregistered: [],
    countMismatch: [],
    envSkipped: [],
  };
  const known = new Set([...texts(baseline.tests), ...addedIds(baseline)]);
  const byId = new Map(result.tests.map((t) => [t.id, t]));
  const reasons = dict(baseline.reasons);
  const skips = dict(baseline.skips);
  const listed = (groupName, t) => texts(own(dict(own(skips, groupName)), t.reason)).includes(t.id);

  for (const id of known) if (!byId.has(id)) p.missing.push(id);
  for (const t of result.tests) {
    if (t.fileEntry) {
      // 파일 자체가 시험 하나로 보고된 것: 통과면 '시험이 하나도 없는 파일'이고, 아니면 읽다가 죽은 파일이다. 등록할 수 있는 시험이 아니다.
      if (t.status === "pass") p.emptyFile.push(t.file);
      else p.failed.push(t.id);
      continue;
    }
    const registered = known.has(t.id);
    if (!registered) p.unregistered.push(t.id);
    if (t.status === "fail") p.failed.push(t.id);
    else if (t.status === "todo") p.todo.push(t.id);
    if (t.expectFailure) p.expectFailure.push(t.id);
    if (t.status !== "skip") continue;
    const entry = { id: t.id, reason: t.reason };
    if (!t.reason) {
      p.noReason.push(t.id);
      continue;
    }
    const r = own(reasons, t.reason);
    if (!isObject(r)) {
      p.unknownReason.push(entry);
    } else if (texts(r.on).includes(platform)) {
      if (registered && !listed(platform, t)) p.newlySkipped.push(entry);
    } else if (!isText(r.when)) {
      p.wrongPlatform.push(entry);
    } else if (!holds(r.when, where)) {
      p.conditionFalse.push(entry);
    } else if (registered && !listed("env", t)) {
      p.newlySkipped.push(entry);
    } else {
      p.envSkipped.push(entry);
    }
  }
  for (const s of result.suites ?? []) p.suiteSkipped.push(s.id);
  // 실패한 묶음. 안쪽 시험이나 안쪽 묶음이 실패해서 따라 실패한 것(subtestsFailed)은, 그 안쪽 실패가 따로 적히므로 한 번 더 적지 않는다.
  // 따라 실패했다는데 실패한 안쪽이 보이지 않거나, 실패 종류를 모르면 적는다 (놓치지 않게).
  const suiteFailures = result.suiteFailures ?? [];
  const inside = (id, parent) => id.startsWith(parent + SEP);
  for (const s of suiteFailures) {
    const followed =
      s.failure === "subtestsFailed" &&
      (result.tests.some((t) => t.status === "fail" && inside(t.id, s.id)) || suiteFailures.some((o) => o !== s && inside(o.id, s.id)));
    if (!followed) p.suiteFailed.push(s.id);
  }
  // 이 운영체제에서 건너뛴다고 적힌 시험이 실제로는 돌았는가
  for (const id of new Set(idsOf(own(skips, platform)))) {
    const t = byId.get(id);
    if (t && t.status !== "skip") p.unexpectedRun.push(id);
  }
  // 센 숫자를 Node.js가 낸 합계와 맞춰 본다 (세는 방식이 어긋나면 이 도구를 믿을 수 없다)
  const c = result.counts;
  const n = result.node;
  if (!n) {
    p.countMismatch.push("Node.js가 낸 합계를 읽지 못해서, 센 숫자가 맞는지 확인하지 못했습니다.");
  } else {
    const pairs = [
      ["전체", c.tests, n.tests],
      ["통과", c.pass, n.pass],
      ["실패(취소 포함)", c.fail, (n.fail ?? NaN) + (n.cancelled ?? 0)],
      ["건너뜀", c.skip, n.skipped],
      ["할 일", c.todo, n.todo],
    ];
    const off = pairs.filter(([, mine, theirs]) => mine !== theirs).map(([label, mine, theirs]) => `${label} ${mine}≠${theirs}`);
    if (off.length) p.countMismatch.push(`센 숫자가 Node.js의 합계와 다릅니다 (이 도구≠Node.js): ${off.join(", ")}`);
  }
  return p;
}

export function countProblems(p) {
  return Object.entries(p).reduce((sum, [kind, list]) => (kind === "envSkipped" ? sum : sum + list.length), 0);
}

// 기준선 파일의 모양을 본다. 어긋난 곳마다 한 줄씩 돌려준다 (없으면 빈 목록).
// 도구는 모양이 어긋난 기준선 파일로는 시험을 돌리지 않는다.
export function validateBaseline(b) {
  if (!isObject(b)) return ["파일의 내용이 { … } 모양이 아닙니다."];
  if (!Array.isArray(b.tests)) return ["tests(기준선 시험 목록)가 없거나 목록([ … ])이 아닙니다."];
  const out = [];
  const registered = new Set();
  const take = (list, label) => {
    if (!Array.isArray(list)) return out.push(`${label}: 시험 이름 목록([ … ])이 아닙니다.`);
    for (const id of list) {
      if (!isText(id)) out.push(`${label}: 시험 이름이 글자가 아닌 항목이 있습니다.`);
      else if (registered.has(id)) out.push(`${label}: 같은 시험이 두 번 적혀 있습니다 — ${id}`);
      else registered.add(id);
    }
  };
  take(b.tests, "tests");
  if (b.added !== undefined) {
    if (!Array.isArray(b.added)) out.push("added: 목록([ … ])이 아닙니다.");
    else {
      b.added.forEach((a, i) => {
        if (!isObject(a) || !isText(a.task)) out.push(`added의 ${i + 1}번째: { "task": 작업 이름, "tests": [ … ] } 모양이 아닙니다.`);
        else take(a.tests, `added(${a.task})`);
      });
    }
  }
  if (b.reasons !== undefined && !isObject(b.reasons)) out.push("reasons: { 사유: { … } } 모양이 아닙니다.");
  const reasons = dict(b.reasons);
  for (const [reason, value] of Object.entries(reasons)) {
    const label = `reasons의 "${reason}"`;
    const r = dict(value);
    if (!Array.isArray(r.on) || !r.on.every(isText)) out.push(`${label}: on(이 사유가 통하는 운영체제 목록)이 없거나 목록이 아닙니다.`);
    if (r.when !== undefined && !Object.hasOwn(CONDITIONS, r.when)) out.push(`${label}: when에 적힌 환경 조건을 모릅니다 (쓸 수 있는 것: ${Object.keys(CONDITIONS).join(", ")}).`);
    if (!isText(r.why)) out.push(`${label}: 왜 괜찮은지(why)가 없습니다.`);
  }
  if (b.skips !== undefined && !isObject(b.skips)) out.push("skips: { 운영체제: { 사유: [ … ] } } 모양이 아닙니다.");
  for (const [groupName, byReason] of Object.entries(dict(b.skips))) {
    if (!isObject(byReason)) {
      out.push(`skips.${groupName}: { 사유: [ 시험 이름, … ] } 모양이 아닙니다.`);
      continue;
    }
    for (const [reason, ids] of Object.entries(byReason)) {
      const label = `skips.${groupName}의 "${reason}"`;
      const r = own(reasons, reason);
      if (!isObject(r)) out.push(`${label}: 사유 목록(reasons)에 없는 사유입니다.`);
      else if (groupName === "env" && !isText(r.when)) out.push(`${label}: 환경 조건(when)이 없는 사유는 skips.env에 적을 수 없습니다.`);
      else if (groupName !== "env" && !texts(r.on).includes(groupName)) out.push(`${label}: 이 운영체제에서 통하지 않는 사유입니다 (reasons의 on에 ${groupName}이 없습니다).`);
      if (!Array.isArray(ids)) {
        out.push(`${label}: 시험 이름 목록([ … ])이 아닙니다.`);
        continue;
      }
      for (const id of ids) if (!registered.has(id)) out.push(`${label}: 등록되지 않은 시험입니다 — ${String(id)}`);
    }
  }
  return out;
}

// 기준선 파일이 '덧붙이기만' 됐는지 본다 (이전 것 → 새 것). 고쳐진 곳마다 한 줄씩 돌려준다.
// 괜찮은 것: 새 시험 등록(건너뜀 목록에 함께 적는 것 포함), 새 사유, 새 운영체제의 건너뜀 목록, 더 엄격해지는 변경(목록에서 빼기, 조건 떼기).
// 안 되는 것: 시험을 빼기, 기록을 고치기, 전부터 있던 시험을 건너뛰어도 되는 목록에 넣기, 사유가 통하는 범위를 넓히기,
//             건너뜀 목록을 통째로 지우기(지웠다가 '새 목록'으로 다시 넣는 길을 막는다 — 비우는 것은 된다).
// 환경 사유 목록(skips.env)은 사유별로 본다: 사유마다 통하는 환경이 달라서, 다른 사유 아래로 옮겨 적는 것도 범위를 넓히는 일이다.
export function checkAppendOnly(prev, next) {
  const out = [];
  const before = dict(prev);
  const after = dict(next);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(before.tests, after.tests)) out.push("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다. 이 목록은 고정입니다.");
  if (!same(before.base, after.base) || !same(before.recorded, after.recorded)) out.push("기준선 파일: 기준 지점(base)이나 그날 기록한 숫자(recorded)가 바뀌었습니다. 고정입니다.");
  const afterAdded = new Set(addedIds(after));
  const dropped = addedIds(before).filter((id) => !afterAdded.has(id));
  if (dropped.length) out.push(`기준선 파일: 등록돼 있던 시험 ${dropped.length}개가 빠졌습니다 (예: ${dropped[0]}).`);
  const known = new Set([...texts(before.tests), ...addedIds(before)]);
  const afterSkips = dict(after.skips);
  for (const [groupName, was] of Object.entries(dict(before.skips))) {
    const now = own(afterSkips, groupName);
    if (!isObject(now)) {
      out.push(`기준선 파일: 건너뜀 목록(skips.${groupName})이 없어졌습니다. 목록은 비울 수는 있어도 지울 수는 없습니다.`);
      continue;
    }
    if (groupName === "env") continue; // 환경 사유 목록은 아래에서 사유별로 본다
    const had = new Set(idsOf(was));
    const widened = idsOf(now).filter((id) => known.has(id) && !had.has(id));
    if (widened.length) out.push(`기준선 파일: 전부터 있던 시험 ${widened.length}개가 건너뛰어도 되는 목록(skips.${groupName})에 새로 들어갔습니다 (예: ${widened[0]}).`);
  }
  // 환경 사유: 전부터 있던 시험은, 전에도 '그 사유' 아래에 있었을 때만 그 사유 아래에 둘 수 있다.
  // (운영체제 목록은 그 안의 어느 사유든 그 운영체제에서 늘 통하므로, 사유를 옮겨 적어도 범위가 넓어지지 않는다)
  const envWas = dict(own(dict(before.skips), "env"));
  for (const [reason, ids] of Object.entries(dict(own(afterSkips, "env")))) {
    const had = new Set(texts(own(envWas, reason)));
    const moved = texts(ids).filter((id) => known.has(id) && !had.has(id));
    if (moved.length) out.push(`기준선 파일: 전부터 있던 시험 ${moved.length}개가 환경 사유 "${reason}" 아래에 새로 적혔습니다 (예: ${moved[0]}). 환경 사유는 사유마다 통하는 환경이 달라서, 전에도 그 사유 아래에 있던 시험만 둘 수 있습니다.`);
  }
  const afterReasons = dict(after.reasons);
  for (const [reason, was] of Object.entries(dict(before.reasons))) {
    const now = own(afterReasons, reason);
    if (!isObject(now)) continue; // 사유를 없애면 그 사유로는 더 건너뛸 수 없다 (더 엄격)
    const more = texts(now.on).filter((os) => !texts(dict(was).on).includes(os));
    const whenChanged = now.when !== undefined && now.when !== dict(was).when;
    if (more.length || whenChanged) out.push(`기준선 파일: 사유 "${reason}"가 통하는 범위가 넓어졌습니다.`);
    // 환경 조건이 있는 사유에서 운영체제를 빼면, 그 운영체제에서는 이 사유가 환경 사유로 통하게 된다 (skips.env에 적힌 시험을 건너뛸 수 있게 된다)
    const fewer = texts(dict(was).on).filter((os) => !texts(now.on).includes(os));
    if (fewer.length && now.when !== undefined) {
      out.push(`기준선 파일: 환경 조건이 있는 사유 "${reason}"에서 운영체제(${fewer.join(", ")})를 뺐습니다. 그 운영체제에서는 이 사유가 환경 사유로 통하게 되어, 건너뛸 수 있는 범위가 넓어집니다.`);
    }
  }
  return out;
}

// 등록되지 않은 새 시험을 덧붙인 새 기준선을 돌려준다 (받은 것은 고치지 않는다).
// tests: 새 시험들 ({ id, status, reason }). added에 덧붙이고, 건너뛴 시험은 건너뜀 목록에도 적는다:
// 이 운영체제에서 통하는 사유면 skips.<운영체제>에, 환경 사유면 skips.env에.
export function addNew(baseline, tests, task, platform) {
  const next = structuredClone(baseline);
  if (!Array.isArray(next.added)) next.added = [];
  const ids = tests.map((t) => t.id);
  const last = next.added.at(-1);
  if (isObject(last) && last.task === task && Array.isArray(last.tests)) last.tests.push(...ids);
  else next.added.push({ task, tests: ids });
  for (const t of tests) {
    if (t.status !== "skip") continue;
    const r = dict(own(dict(next.reasons), t.reason));
    const groupName = texts(r.on).includes(platform) ? platform : "env";
    if (!isObject(next.skips)) next.skips = {};
    if (!isObject(own(next.skips, groupName))) next.skips[groupName] = {};
    const byReason = next.skips[groupName];
    if (!Array.isArray(own(byReason, t.reason))) byReason[t.reason] = [];
    byReason[t.reason].push(t.id);
  }
  return next;
}

// 프로그램을 PATH에서 찾아 전체 경로를 돌려준다 (없으면 null). 절대 경로로 적힌 폴더만 본다.
// 이름만 주고 실행하면 윈도우는 '지금 폴더'를 먼저 찾아서, 시험하는 폴더에 같은 이름의 파일이 있으면 그것이 실행된다.
// isFile(경로)는 부르는 쪽이 준다 (여기서는 파일을 읽지 않는다).
export function findOnPath(name, pathValue, { platform = process.platform, isFile }) {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix;
  const file = win ? `${name}.exe` : name;
  for (let dir of String(pathValue ?? "").split(p.delimiter)) {
    if (win) dir = dir.replace(/^"(.*)"$/, "$1");
    const absolute = win ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(dir) : p.isAbsolute(dir);
    if (!absolute) continue; // 빈 항목, 지금 폴더(.), 상대 경로는 건너뛴다
    const candidate = p.join(dir, file);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

// git 훅 안에서는 git이 GIT_DIR · GIT_INDEX_FILE 같은 환경변수로 '지금 일하던 저장소'를 가리켜 둔다.
// 그것을 물려받은 채 다른 폴더에서 git을 실행하면, 그 폴더의 저장소가 아니라 그 저장소를 읽고 쓰게 된다.
// 아래는 git이 '저장소마다 다른 값'으로 치는 변수(git rev-parse --local-env-vars) 가운데, 저장소의 위치나
// 그 저장소에만 맞는 상태를 가리키는 것들이다 (명령줄 설정을 전하는 GIT_CONFIG_PARAMETERS · GIT_CONFIG_COUNT는 남긴다).
const GIT_LOCATION_VARS = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_CONFIG",
]);
// 환경변수 묶음에서 위 변수들을 뺀 새 묶음을 돌려준다 (받은 것은 고치지 않는다). 윈도우는 변수 이름의 대소문자를 가리지 않는다.
export function withoutGitLocation(env, platform = process.platform) {
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    if (!GIT_LOCATION_VARS.has(platform === "win32" ? name.toUpperCase() : name)) out[name] = value;
  }
  return out;
}

// ── 결과표 ────────────────────────────────────────────
// baseProblems: 기준선 파일을 이전 것과 비교해서 나온 문제. runProblems: 시험 프로그램이 실패로 끝났다는 것 (둘 다 글자 목록)
function summarize({ result, baseline, problems, baseProblems = [], runProblems = [], platform }) {
  const byId = new Map(result.tests.map((t) => [t.id, t]));
  const tally = (ids) => {
    const found = ids.map((id) => byId.get(id)).filter(Boolean);
    const count = (s) => found.filter((t) => t.status === s).length;
    return { listed: ids.length, missing: ids.length - found.length, pass: count("pass"), fail: count("fail"), skip: count("skip"), todo: count("todo") };
  };
  const frozen = tally(texts(baseline.tests));
  const added = tally(addedIds(baseline));
  const todoNote = frozen.todo ? ` · 할 일 표시 ${frozen.todo}` : "";
  const line =
    `기준선 ${frozen.listed}개 ${frozen.missing ? `가운데 ${frozen.missing}개 없음` : "모두 있음"}` +
    ` · 통과 ${frozen.pass} · 실패 ${frozen.fail} · 건너뜀 ${frozen.skip}${todoNote} · 사유 없는 건너뜀 ${problems.noReason.length}`;

  const reasons = dict(baseline.reasons);
  const envIds = new Set(problems.envSkipped.map((e) => e.id));
  const groups = new Map();
  for (const t of result.tests) {
    if (t.status !== "skip") continue;
    const key = t.reason || "(사유 없음)";
    if (!groups.has(key)) groups.set(key, { reason: key, why: dict(own(reasons, t.reason)).why ?? "", ids: [], env: 0 });
    const g = groups.get(key);
    g.ids.push(t.id);
    if (envIds.has(t.id)) g.env += 1;
  }

  const both = (e) => `${e.id} (사유: ${e.reason})`;
  const issues = [
    ...problems.missing.map((id) => `없어짐: ${id}`),
    ...problems.failed.map((id) => `실패: ${id}`),
    ...problems.suiteFailed.map((id) => `묶음(describe) 실패: ${id}`),
    ...problems.todo.map((id) => `'할 일(todo)' 표시: ${id}`),
    ...problems.expectFailure.map((id) => `'실패 예상(expectFailure)' 표시: ${id}`),
    ...problems.suiteSkipped.map((id) => `묶음(describe)을 통째로 건너뛰거나 '할 일'로 표시함: ${id}`),
    ...problems.emptyFile.map((file) => `시험이 하나도 없는 시험 파일: ${file}`),
    ...problems.noReason.map((id) => `사유 없이 건너뜀: ${id}`),
    ...problems.unknownReason.map((e) => `목록에 없는 사유로 건너뜀: ${both(e)}`),
    ...problems.wrongPlatform.map((e) => `이 운영체제(${platform})에 맞지 않는 사유로 건너뜀: ${both(e)}`),
    ...problems.conditionFalse.map((e) => `이 환경에서는 통하지 않는 사유로 건너뜀: ${both(e)}`),
    ...problems.newlySkipped.map((e) => `돌던 시험이 건너뛰어짐: ${both(e)}`),
    ...problems.unexpectedRun.map((id) => `건너뛴다고 기록된 시험이 실제로는 돎: ${id}`),
    ...problems.unregistered.map((id) => `등록되지 않은 새 시험: ${id}`),
    ...problems.countMismatch,
    ...runProblems,
    ...baseProblems,
  ];
  const hints = [];
  if (problems.unregistered.length) hints.push("새 시험을 등록하려면: node tools/check-tests.mjs --add <작업 이름>  (기준선 파일의 added에 덧붙입니다)");
  if (problems.unexpectedRun.length) hints.push("이제 도는 시험은 기준선 파일의 skips에서 빼 주세요 (기록이 사실과 같아야 합니다).");
  if (problems.newlySkipped.length) {
    hints.push("등록된 시험은 기준선 파일의 skips에 그 사유로 적혀 있을 때만 건너뛸 수 있습니다. 전부터 있던 시험을 거기에 새로 넣을 수는 없습니다.");
    if (!isObject(own(dict(baseline.skips), platform))) {
      hints.push(`이 운영체제의 건너뜀 목록(skips.${platform})이 기준선 파일에 아직 없습니다. 처음 돌려 보는 운영체제라면, 건너뛴 시험이 여기서 정말 돌 수 없는지 확인한 뒤 목록을 만들어 주세요.`);
    }
  }
  if (problems.conditionFalse.length) hints.push("환경 사유는 정말 그런 환경일 때만 통합니다 (예: 'git이 없음'은 git이 없는 개인 PC에서만). 자동 확인에서는 시험이 모두 돌아야 합니다.");
  if (problems.suiteFailed.length) hints.push("묶음의 준비·뒷정리(before·after 등)에서 오류가 났습니다. 위쪽 출력에서 그 묶음의 ✖ 표시와 오류를 확인하세요 (안쪽 시험은 통과로 보일 수 있습니다).");
  if (problems.suiteSkipped.length) hints.push("묶음을 건너뛰면 그 안의 시험이 하나도 보고되지 않습니다. 묶음이 아니라 시험마다 사유를 적어 건너뛰세요.");
  if (problems.emptyFile.length) hints.push("test 폴더 안의 .js 파일은 모두 시험 파일로 실행됩니다. 도우미 파일은 test 폴더 밖에 두고, 시험 파일이 중간에 스스로 끝나지(process.exit) 않게 해 주세요.");
  if (problems.expectFailure.length) hints.push("'실패 예상' 표시가 붙은 시험은 실패해도 통과로 보고됩니다. 표시를 떼고 시험이 실제로 통과하게 해 주세요.");
  return { frozen, added, line, groups: [...groups.values()], issues, hints, total: result.counts };
}

const tallyText = (t) => `${t.listed - t.missing}개 · 통과 ${t.pass} · 실패 ${t.fail} · 건너뜀 ${t.skip}`;
const groupTitle = (g) => `${g.reason} — ${g.ids.length}개${g.env ? ` (그중 ${g.env}개는 이 환경이라서 건너뜀)` : ""}`;

// 터미널에 찍는 결과표
export function formatReport(view) {
  const s = summarize(view);
  const out = [];
  out.push(`━━ 시험 결과표 ━━ ${view.platform} · Node.js ${view.node}`);
  out.push(`${s.line}  (기준 지점 ${view.baseline.base})`);
  out.push(`그 뒤 더한 시험 ${tallyText(s.added)}${s.added.missing ? ` · 없어짐 ${s.added.missing}` : ""}`);
  out.push(`전체 ${s.total.tests}개 · 통과 ${s.total.pass} · 실패 ${s.total.fail} · 건너뜀 ${s.total.skip}${s.total.todo ? ` · 할 일 표시 ${s.total.todo}` : ""}`);
  out.push("");
  if (s.groups.length) {
    out.push(`건너뛴 시험 ${s.total.skip}개 (사유별)`);
    for (const g of s.groups) {
      out.push(`  ▸ ${groupTitle(g)}`);
      if (g.why) out.push(`    왜 괜찮은가: ${g.why}`);
      for (const id of g.ids) out.push(`      - ${id}`);
    }
  } else {
    out.push("건너뛴 시험 없음");
  }
  out.push("");
  for (const note of view.notes ?? []) out.push(`참고: ${note}`);
  if (s.issues.length) {
    out.push(`✖ 문제 ${s.issues.length}건`);
    for (const issue of s.issues) out.push(`  · ${issue}`);
    for (const hint of s.hints) out.push(`  → ${hint}`);
  } else {
    out.push("✔ 문제 없음");
  }
  return out.join("\n");
}

// 깃허브 작업 요약(마크다운)에 적는 결과표
export function formatMarkdown(view) {
  const s = summarize(view);
  const cell = (text) => String(text).replace(/\|/g, "\\|");
  const out = [];
  out.push(`### 시험 결과표 — ${view.platform} · Node.js ${view.node}`, "");
  out.push("| | 개수 | 통과 | 실패 | 건너뜀 |", "|---|---:|---:|---:|---:|");
  out.push(`| 전체 | ${s.total.tests} | ${s.total.pass} | ${s.total.fail} | ${s.total.skip} |`);
  out.push(`| 기준선 (${cell(view.baseline.base)}) | ${s.frozen.listed - s.frozen.missing} / ${s.frozen.listed} | ${s.frozen.pass} | ${s.frozen.fail} | ${s.frozen.skip} |`);
  out.push(`| 그 뒤 더한 시험 | ${s.added.listed - s.added.missing} / ${s.added.listed} | ${s.added.pass} | ${s.added.fail} | ${s.added.skip} |`, "");
  out.push(`**${s.line}**`, "");
  for (const note of view.notes ?? []) out.push(`참고: ${note}`, "");
  if (s.issues.length) {
    out.push(`**✖ 문제 ${s.issues.length}건**`, "");
    for (const issue of s.issues) out.push(`- ${issue}`);
    for (const hint of s.hints) out.push(`- → ${hint}`);
  } else {
    out.push("**✔ 문제 없음**");
  }
  out.push("");
  if (s.groups.length) {
    out.push(`<details><summary>건너뛴 시험 ${s.total.skip}개 (사유별)</summary>`, "");
    for (const g of s.groups) {
      out.push(`- **${groupTitle(g)}**${g.why ? ` — ${g.why}` : ""}`);
      for (const id of g.ids) out.push(`  - \`${id.replace(/`/g, "'")}\``);
    }
    out.push("", "</details>", "");
  }
  return out.join("\n");
}
