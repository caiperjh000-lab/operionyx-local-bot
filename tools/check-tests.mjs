// 시험을 돌리고 결과표를 낸다: node tools/check-tests.mjs   (설명: docs/testing.md)
//  - 통과·실패·건너뜀을 세고, 건너뛴 시험을 사유별로 전부 보여 준다.
//  - 기준선(test/baseline.json)에 적힌 시험이 사라졌거나, 사유 없이 건너뛰었거나, 돌던 시험이 건너뜀으로 바뀌었으면 1로 끝난다.
//  - 시험이 실패하면 node --test가 끝난 값 그대로 끝난다 (npm test보다 느슨해지지 않는다).
// 이 도구가 실행하는 것은 node --test와, 이전 기준선 파일을 읽는 git 명령뿐이다 (셸을 거치지 않고, 인자는 고정).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { addNew, checkAppendOnly, classify, compare, countProblems, findOnPath, formatMarkdown, formatReport, relativeInside, validateBaseline, withoutGitLocation } from "./check-tests-lib.mjs";

const USAGE = `쓰는 법: node tools/check-tests.mjs [옵션]
  --add <작업 이름>    등록되지 않은 새 시험을 기준선 파일의 added에 덧붙인다 (예: --add 0-2)
  --base <git 지점>    그 지점의 기준선 파일과 비교해, 덧붙이기 말고 고친 곳이 있으면 실패한다 (환경변수 CHECK_TESTS_BASE로도 줄 수 있다)
                       주지 않으면 받아 둔 origin/main을 바탕으로 비교할 지점을 정하고, 무엇과 비교했는지 알린다
                       (지금 커밋이 그것과 같거나 그보다 뒤에 있으면, 아직 커밋하지 않은 변경만 비교한다)
                       받아 둔 origin/main도 없으면 비교하지 않고, 그렇다고 알린다
  --root <폴더>        시험을 돌릴 폴더 (기본: 지금 폴더)
  --baseline <파일>    기준선 파일 (기본: <폴더>/test/baseline.json)
  --allow-env          설정 파일(.env)이 있는 폴더에서도 돌린다 (실제 봇 폴더에서는 쓰지 마세요)`;

function parseArgs(argv) {
  const o = { root: process.cwd(), baseline: "", add: "", base: process.env.CHECK_TESTS_BASE || "", allowEnv: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} 뒤에 값이 필요합니다.`);
      return v;
    };
    if (a === "--root") o.root = value();
    else if (a === "--baseline") o.baseline = value();
    else if (a === "--add") o.add = value();
    else if (a === "--base") o.base = value();
    else if (a === "--allow-env") o.allowEnv = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`모르는 옵션: ${a}`);
  }
  if (o.add && !/^[\w.-]{1,40}$/.test(o.add)) throw new Error("--add의 작업 이름은 영문자·숫자·점·줄표(-)·밑줄(_)만 쓸 수 있습니다 (예: 0-2).");
  return o;
}

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const USUAL_BASELINE = "test/baseline.json"; // 기준선 파일이 늘 있는 자리 (시험 폴더에서 본 경로)
const BOM = String.fromCharCode(0xfeff); // 메모장 같은 편집기가 파일 맨 앞에 붙이는 보이지 않는 표시
const parseJson = (text) => JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);

// 시험 폴더에서 git을 실행하는 함수를 돌려준다 (읽는 명령에만 쓴다).
// gitExe: PATH에서 찾은 git의 전체 경로 (이름만으로 실행하지 않는다 — 시험하는 폴더 안의 git.exe가 실행될 수 있어서)
// 물려받은 GIT_DIR 같은 변수는 빼고 실행한다: 이 도구가 git 훅 안에서 돌 때, 훅을 부른 저장소가 아니라 시험 폴더의 저장소를 읽게.
const gitIn = (root, gitExe) => (args) => {
  const r = spawnSync(gitExe, args, { cwd: root, encoding: "utf8", env: withoutGitLocation(process.env), windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  return { ok: r.status === 0, out: r.stdout || "" };
};

// 비교할 지점을 주지 않았을 때 쓸 지점을 정한다: 받아 둔 origin/main을 바탕으로 (없으면 null — 비교하지 못한다).
// git으로 받은 폴더(.git이 있는 폴더)에서만 찾는다 — 그렇지 않은 폴더에서 찾으면 바깥 폴더의 저장소를 보게 될 수 있다.
// 돌려주는 것: { ref: git에 넘길 지점, kind: 어떤 경우인지, shown: 안내 글에 적을 이름(있을 때만) }
//   kind "head":    지금 커밋이 받아 둔 origin/main 그 자체이거나 그보다 뒤에 있다 (지금 커밋의 내용은 모두 origin/main에 들어 있다).
//                   커밋된 것끼리는 비교할 것이 없으므로 지금 커밋과 비교한다 — 커밋하지 않은 변경만 드러난다 (결과표에 그렇게 적는다).
//                   이때 origin/main과 비교하면: 같을 때는 '이전 것과 비교했다'는 말이 사실과 다르고,
//                   뒤에 있을 때는 origin/main에서 그 뒤에 더해진 시험이 '빠졌다'고 잘못 걸린다.
//   kind "fork":    지금 커밋과 origin/main이 서로 갈라져 나아갔다. 갈라져 나온 지점(둘의 공통 조상)과 비교한다
//                   (origin/main과 비교하면, 갈라진 뒤 origin/main에서 더해진 시험이 '빠졌다'고 잘못 걸린다).
//   kind "fetched": 받아 둔 origin/main 그 자체와 비교한다 (지금 커밋이 origin/main보다 앞서 있는 보통의 경우).
//                   갈라져 나온 지점을 찾지 못한 경우에도 이렇게 한다 — 비교를 건너뛰는 쪽이 아니라 하는 쪽으로.
//                   갈라져 나온 지점에 기준선 파일이 아직 없는 경우에도 이렇게 한다: 그 지점과 비교하면 '처음 넣는 변경'이라며
//                   아무것도 비교하지 않게 되는데, origin/main에는 기준선 파일이 이미 있을 수 있다
//                   (예: 내 작업이 '한 커밋으로 합치기'로 main에 들어간 뒤, 옛 가지에서 작업을 이어 가는 경우).
// 받아 둔 origin/main은 정확한 자리(refs/remotes/…)로 가리킨다: 이름만(origin/main) 주면, 같은 이름의 이름표나 가지가 있을 때 git이 그쪽을 먼저 고른다.
const DEFAULT_BASE = "refs/remotes/origin/main";
const DEFAULT_BASE_SHOWN = "origin/main";
function defaultBase(root, gitExe, gitCheckout) {
  if (!gitExe || !gitCheckout) return null;
  const git = gitIn(root, gitExe);
  const commit = (name) => {
    const r = git(["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
    return r.ok ? r.out.trim() : "";
  };
  const fetched = commit(DEFAULT_BASE);
  if (!fetched) return null;
  const head = commit("HEAD");
  if (head === fetched) return { ref: "HEAD", kind: "head" };
  // 갈라져 나온 지점: 지금 커밋과 받아 둔 origin/main의 공통 조상 (이어진 이력이 없으면 찾지 못한다)
  const found = head ? git(["merge-base", head, fetched]) : { ok: false, out: "" };
  const fork = found.ok ? found.out.trim() : "";
  if (fork && fork === head) return { ref: "HEAD", kind: "head" };
  // 갈라져 나온 지점에 기준선 파일이 있는지 (목록을 읽지 못했으면 없는 것으로 본다 — origin/main과 비교하는 쪽으로)
  const forkHasBaseline = () => {
    const tree = git(["ls-tree", "-z", "--name-only", fork, "--", USUAL_BASELINE]);
    return tree.ok && tree.out !== "";
  };
  if (fork && fork !== fetched && forkHasBaseline()) return { ref: fork, kind: "fork", shown: fork.slice(0, 7) };
  return { ref: DEFAULT_BASE, kind: "fetched", shown: DEFAULT_BASE_SHOWN };
}

// 비교할 지점(ref)의 기준선 파일과 지금 것을 비교한다. 돌려주는 것: 문제 목록과 참고 사항
// shown: 안내 글에 적을 지점의 이름 (주지 않으면 ref 그대로)
function compareWithBase(root, ref, baselineFile, baseline, gitExe, shown = ref) {
  const stop = (text) => ({ problems: [`기준선 파일: ${text}`], notes: [] });
  if (!/^[A-Za-z0-9][\w./~^-]*$/.test(ref)) return stop("비교할 지점의 이름이 올바르지 않습니다.");
  const rel = relativeInside(root, baselineFile);
  if (!rel) return stop("시험 폴더 밖에 있는 기준선 파일은 이전 것과 비교할 수 없습니다.");
  if (!gitExe) return stop("git을 찾지 못해서 이전 것과 비교하지 못했습니다.");
  const git = gitIn(root, gitExe);
  if (!git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok) return stop(`비교할 지점(${shown})을 찾지 못했습니다. 덧붙이기만 했는지 확인하지 못했습니다.`);
  // 그 지점에 기준선 파일이 있었는지: 목록을 받아서 본다. (읽기에 실패한 것을 '없었다'로 읽으면 확인을 건너뛰게 된다)
  const tree = git(["ls-tree", "-z", "--name-only", ref, "--", rel]);
  if (!tree.ok) return stop(`비교할 지점(${shown})에 기준선 파일이 있었는지 확인하지 못했습니다.`);
  // 늘 있는 자리(test/baseline.json)가 아닌 파일을 읽었는데 그 지점의 늘 있는 자리에는 기준선 파일이 있다면, 다른 파일을 읽은 것이다
  // (링크를 거쳐 읽으면 실제 경로가 달라진다). 그대로 비교하면 확인을 건너뛰게 된다:
  //  - 지금 읽은 파일이 그 지점에 없을 때: '처음 넣는 변경'으로 알고 통과한다
  //  - 지금 읽은 파일이 그 지점에도 있을 때: 자기 자신하고만 비교하고, 늘 있는 자리의 기준선 파일은 한 번도 보지 않는다
  if (rel !== USUAL_BASELINE) {
    const usual = git(["ls-tree", "-z", "--name-only", ref, "--", USUAL_BASELINE]);
    if (!usual.ok) return stop(`비교할 지점(${shown})에 기준선 파일이 있었는지 확인하지 못했습니다.`);
    if (usual.out) {
      return stop(
        tree.out
          ? `비교할 지점(${shown})에는 기준선 파일(${USUAL_BASELINE})이 있는데, 지금 읽은 기준선 파일은 다른 파일(${rel})입니다. 링크를 거쳐 읽었거나 다른 파일을 가리킨 경우라서, 그 지점의 기준선 파일과 비교하지 못했습니다.`
          : `비교할 지점(${shown})에는 기준선 파일(${USUAL_BASELINE})이 있는데, 지금 읽은 기준선 파일(${rel})은 그 지점에 없습니다. 링크를 거쳐 읽었거나 다른 파일을 가리킨 경우라서, 이전 것과 비교하지 못했습니다.`,
      );
    }
  }
  // 그 지점에 기준선 파일이 아예 없다: 기준선 파일을 처음 넣는 변경이다
  if (!tree.out) return { problems: [], notes: [`비교할 지점(${shown})에는 기준선 파일이 아직 없습니다 (처음 넣는 변경).`] };
  const old = git(["show", `${ref}:./${rel}`]);
  let prev;
  try {
    if (!old.ok) throw new Error("git show");
    prev = parseJson(old.out);
  } catch {
    return stop(`비교할 지점(${shown})의 기준선 파일을 읽지 못했습니다.`);
  }
  return { problems: checkAppendOnly(prev, baseline), notes: [] };
}

function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    console.log(USAGE);
    return 0;
  }
  let root;
  try {
    root = fs.realpathSync.native(path.resolve(o.root));
  } catch {
    console.error(`폴더를 찾을 수 없습니다: ${o.root}`);
    return 2;
  }
  if (!o.allowEnv && fs.existsSync(path.join(root, ".env"))) {
    console.error(
      [
        "이 폴더에는 설정 파일(.env)이 있어서 시험을 돌리지 않았습니다.",
        "시험은 봇의 설정과 상태 파일을 읽고 쓸 수 있으므로, 실제 봇 폴더가 아닌 개발용 사본에서 돌리세요.",
        "(개발용 사본인데 .env를 일부러 둔 경우에만: --allow-env)",
      ].join("\n"),
    );
    return 2;
  }
  let baselineFile = o.baseline ? path.resolve(o.baseline) : path.join(root, USUAL_BASELINE);
  let baseline;
  try {
    // 실제 경로로 바꿔 둔다 (대소문자 · 링크 · 윈도우의 짧은 이름을 풀어서) — 이전 것과 비교할 때 같은 파일을 가리키도록
    baselineFile = fs.realpathSync.native(baselineFile);
    baseline = parseJson(fs.readFileSync(baselineFile, "utf8"));
  } catch {
    // 읽지 못한 까닭(오류 글)에는 파일의 내용이 섞여 나올 수 있어서 내지 않는다 (실수로 .env 같은 파일을 가리킨 경우)
    console.error(`기준선 파일을 읽을 수 없습니다: ${baselineFile}\n파일이 없거나 JSON 형식이 아닙니다.`);
    return 2;
  }
  const shape = validateBaseline(baseline);
  if (shape.length) {
    console.error([`기준선 파일의 모양이 올바르지 않습니다: ${baselineFile}`, ...shape.map((line) => `  · ${line}`)].join("\n"));
    return 2;
  }

  // ── 시험 실행 ──
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-tests-run-"));
  const eventsFile = path.join(tmp, "events.jsonl");
  const reporter = new URL("./check-tests-reporter.mjs", import.meta.url).href; // 보고기는 파일 주소(file://)로 넘겨야 어느 폴더에서 돌려도 찾는다
  // 물려받은 GIT_DIR 같은 변수는 빼고 돌린다: 이 도구가 git 훅 안에서 돌 때, 시험이 실행하는 git이 훅을 부른 저장소에 커밋이나 설정을 남기지 않게
  const env = withoutGitLocation(process.env);
  delete env.NODE_TEST_CONTEXT; // 이 도구가 다른 시험 안에서 불렸을 때, 안쪽 node --test가 '시험 파일 하나'처럼 굴지 않게
  let events = [];
  let run;
  try {
    run = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=spec", "--test-reporter-destination=stdout", `--test-reporter=${reporter}`, `--test-reporter-destination=${eventsFile}`],
      { cwd: root, env, stdio: "inherit", windowsHide: true },
    );
    if (fs.existsSync(eventsFile)) {
      for (const text of fs.readFileSync(eventsFile, "utf8").split("\n")) {
        if (!text) continue;
        try {
          events.push(JSON.parse(text));
        } catch {
          events = null; // 한 줄이라도 읽지 못하면 결과 전체를 믿지 않는다
          break;
        }
      }
    } else {
      events = null;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (run.error) console.error(`시험을 실행하지 못했습니다: ${run.error.message}`);
  if (events === null) {
    console.error("\n✖ 시험 결과 기록을 읽지 못해서 결과표를 만들 수 없습니다.");
    return run.status || 1;
  }

  // ── 판정 ──
  const platform = process.platform;
  const gitExe = findOnPath("git", process.env.PATH, { platform, isFile });
  // 어디서 돌렸는지. 환경 사유(예: 'git이 없음')가 지금 정말 맞는 말인지 볼 때 쓴다
  const where = { platform, node: process.version, ci: Boolean(process.env.CI), git: Boolean(gitExe), gitCheckout: fs.existsSync(path.join(root, ".git")), fakeBins: Boolean(process.env.FAKE_BIN_DIR) };
  const result = classify(events, root);
  let problems = compare(result, baseline, where);
  const notes = [];
  if (o.add && problems.unregistered.length) {
    const fresh = new Set(problems.unregistered);
    // 등록은 지울 수 없으므로(덧붙이기만), 다른 문제가 하나도 없는 실행에서만 한다.
    // 예: 시험 파일이 죽은 실행, 시험이 하나도 없는 파일이 섞인 실행에서 등록하면 틀린 목록이 남는다.
    if (run.status !== 0 || countProblems(problems) > fresh.size) {
      notes.push("새 시험을 등록하지 않았습니다: 실패나 다른 문제가 있는 실행에서는 기준선 파일을 고치지 않습니다. 먼저 고친 뒤 다시 실행하세요.");
    } else {
      baseline = addNew(baseline, result.tests.filter((t) => fresh.has(t.id)), o.add, platform);
      fs.writeFileSync(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
      problems = compare(result, baseline, where);
      notes.push(`새 시험 ${fresh.size}개를 기준선 파일에 등록했습니다 (작업 이름: ${o.add}).`);
    }
  }
  // ── 기준선 파일을 이전 것과 비교 ──
  // 비교할 지점: --base(또는 CHECK_TESTS_BASE)로 준 것 → 없으면 받아 둔 origin/main을 바탕으로 정한 것(defaultBase) → 그것도 없으면 비교하지 못한다 (그렇다고 알린다)
  let baseProblems = [];
  const base = o.base ? { ref: o.base, kind: "given" } : defaultBase(root, gitExe, where.gitCheckout);
  if (base) {
    if (base.kind === "fetched") notes.push("비교할 지점을 주지 않아서, 받아 둔 origin/main의 기준선 파일을 이전 것으로 삼았습니다.");
    if (base.kind === "fork") {
      notes.push(
        `비교할 지점을 주지 않아서, 지금 작업이 받아 둔 origin/main에서 갈라져 나온 지점(${base.shown})의 기준선 파일을 이전 것으로 삼았습니다. 받아 둔 origin/main은 그 뒤로 더 나아갔는데, 거기서 더해진 것은 이 비교에 넣지 않았습니다.`,
      );
    }
    if (base.kind === "head") {
      notes.push(
        "비교할 지점을 주지 않았는데, 지금 커밋이 받아 둔 origin/main과 같거나 그보다 뒤에 있어서 커밋된 내용끼리는 비교할 것이 없습니다. 아직 커밋하지 않은 변경만 지금 커밋(HEAD)의 기준선 파일과 비교했습니다. 이전 커밋과 비교하려면: --base <git 지점>",
      );
    }
    const cmp = compareWithBase(root, base.ref, baselineFile, baseline, gitExe, base.shown);
    baseProblems = cmp.problems;
    notes.push(...cmp.notes);
  } else {
    notes.push("기준선 파일을 이전 것과 비교하지 않았습니다 (비교할 지점이 없음). 기준선 파일을 고친 것은 이 실행에서 드러나지 않습니다. 비교하려면: --base <git 지점>");
  }
  if (problems.envSkipped.length) notes.push(`이 환경이라서 건너뛴 시험이 ${problems.envSkipped.length}개 있습니다 (아래 사유별 목록에 표시).`);

  // 시험 프로그램이 0이 아닌 값으로 끝났으면 결과표에도 문제로 적는다. 위 판정에 잡히지 않는 실패가 있기 때문이다
  // (예: 시험은 모두 통과했는데 묶음의 뒷정리가 실패 — 묶음은 시험으로 세지 않는다). 그때 결과표만 '문제 없음'이라고 나오면 안 된다.
  const runProblems =
    run.status === 0
      ? []
      : [`시험 프로그램(node --test)이 실패로 끝났습니다 (끝난 값 ${run.status ?? "없음"}). 위에 실패한 시험이 적혀 있지 않다면 시험 묶음(describe)의 준비·뒷정리에서 난 오류입니다 — 위쪽 출력의 ✖ 표시를 확인하세요.`];
  const view = { result, baseline, problems, baseProblems, runProblems, platform, node: process.version, notes };
  console.log(`\n${formatReport(view)}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${formatMarkdown(view)}\n`, "utf8");
    } catch (e) {
      console.error(`작업 요약에 결과표를 적지 못했습니다: ${e.message}`);
    }
  }
  if (run.status !== 0) return run.status || 1; // 시험 프로그램이 끝난 값 그대로 (신호로 죽었으면 1)
  return countProblems(problems) + baseProblems.length > 0 ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
