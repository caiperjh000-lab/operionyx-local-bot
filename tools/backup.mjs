#!/usr/bin/env node
// OPERIONYX 백업 도구: 만들기·검사·복원·목록. Windows·Linux·macOS 공용, Node.js 내장 기능만 쓴다.
//
//   node tools/backup.mjs create [--out <폴더|파일>] [--force]
//                                [--no-env] [--no-state] [--no-memory] [--no-workspace] [--json]
//   node tools/backup.mjs verify <백업.tar.gz> [--json]
//   node tools/backup.mjs restore <백업.tar.gz> [--force] [--working-dir <경로>] [--memory-dir <경로>]
//                                 [--state-dir <경로>] [--no-install] [--allow-running] [--json]
//   node tools/backup.mjs list [--json]
//
// 백업 파일에는 .env(디스코드 토큰·잠금 비밀값 포함), 상태 파일, 기억, 작업 폴더가 들어간다.
// 비밀값은 화면에 찍지 않는다. 백업 파일은 남에게 보내지 말 것.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import {
  createBackup, verifyBackup, restoreBackup, listBackups, pruneBackups, isEncryptedBackup, BackupError, defaultBotDir,
  DEFAULT_BACKUP_KEEP, DEFAULT_BACKUP_MAX_AGE_DAYS,
} from "./backup-core.mjs";

class CliError extends Error {}

const BOOL_OPTS = new Set([
  "--force",
  "--json",
  "--no-env",
  "--no-state",
  "--no-memory",
  "--no-workspace",
  "--no-install",
  "--allow-running",
  "--start",
  "--encrypt",
  "--dry-run",
  "--help",
  "-h",
]);
const VALUE_OPTS = new Set([
  "--out", "--bot-dir", "--working-dir", "--memory-dir", "--state-dir", "--keep", "--max-age-days",
  "--password-env", "--ignore-file", "--max-file-mb",
]);

const USAGE = `쓰는 법: node tools/backup.mjs <명령> [옵션]

  create   백업 만들기 (기본: backups/ 폴더, 최근 7개·30일 보관 정책)
    --out <폴더|파일>     저장할 폴더 또는 .tar.gz 파일 경로
    --force               같은 이름의 백업 파일을 덮어씀
    --no-env              .env(디스코드 토큰 등)를 빼고 만듦
    --no-state            sessions.json 같은 상태 파일을 뺌
    --no-memory           기억 폴더를 뺌
    --no-workspace        작업 폴더를 뺌
    --encrypt             AES-256-GCM으로 암호화 (BACKUP_PASSWORD 또는 --password-env)
    --password-env <이름> 비밀번호를 읽을 환경 변수 이름 (기본 BACKUP_PASSWORD)
    --keep <N>            최근 N개만 보관 (0 = 개수 제한 없음, 기본 ${DEFAULT_BACKUP_KEEP})
    --max-age-days <D>    D일이 지난 백업 삭제 (0 = 기간 제한 없음, 기본 ${DEFAULT_BACKUP_MAX_AGE_DAYS})
    --ignore-file <파일>  작업 폴더 무시 규칙 파일 (기본 작업 폴더의 .backupignore)
    --max-file-mb <MB>    이 크기를 넘는 파일은 건너뜀 (0 = 제한 없음, 기본 100)

  verify <백업>           매니페스트와 파일 해시가 맞는지 검사
  restore <백업>          백업에서 복원 (봇 코드는 건드리지 않음)
    --force               기존 파일을 덮어씀 (기존 .env·상태 파일은 backups/pre-restore-… 에 보관)
    --working-dir <경로>  WORKING_DIR로 쓸 경로 (기본 ~/claude-workspace)
    --memory-dir <경로>   LOCAL_MEMORY_DIR로 쓸 경로 (기본 ~/.operionyx/memory)
    --state-dir <경로>    STATE_DIR로 쓸 경로 (기본 .)
    --no-install          node_modules가 없어도 npm install 하지 않음
    --allow-running       봇이 실행 중이어도 강행 (권장하지 않음: 먼저 봇을 끄세요)
    --start               manage 스크립트가 복원 뒤 봇을 다시 켤 때 넘김 (이 도구는 무시)
    --password-env <이름> 암호화 백업 비밀번호를 읽을 환경 변수 이름 (기본 BACKUP_PASSWORD)
    (암호화 백업은 비밀번호가 없으면 터미널에서 직접 입력받습니다)

  prune                   보관 정책으로 오래된 백업 정리
    --keep <N>            최근 N개만 보관 (0 = 개수 제한 없음)
    --max-age-days <D>    D일이 지난 백업 삭제 (0 = 기간 제한 없음)
    --dry-run             삭제하지 않고 결과만 보여줌

  list                    백업 폴더의 백업 파일 목록

공통: --bot-dir <폴더> (기본: 이 도구가 있는 봇 폴더), --json (기계가 읽기 좋은 출력)
`;

function camel(name) {
  return name.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseOptions(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      opts._.push(a);
      continue;
    }
    let name = a;
    let inline = null;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0) {
      name = a.slice(0, eq);
      inline = a.slice(eq + 1);
    }
    if (BOOL_OPTS.has(name)) {
      if (inline !== null) throw new CliError(`${name} 옵션에는 값을 넣지 않습니다`);
      opts[camel(name)] = true;
      continue;
    }
    if (VALUE_OPTS.has(name)) {
      let val = inline;
      if (val === null) {
        i += 1;
        if (i >= argv.length) throw new CliError(`${name} 옵션에 값이 없습니다`);
        val = argv[i];
      }
      opts[camel(name)] = val;
      continue;
    }
    throw new CliError(`알 수 없는 옵션: ${a}`);
  }
  return opts;
}

function intOpt(name, raw) {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new CliError(`${name} 옵션은 0 이상의 정수여야 합니다`);
  return n;
}

function envPassword(opts) {
  const envName = opts.passwordEnv || "BACKUP_PASSWORD";
  const value = process.env[envName] || "";
  if (opts.passwordEnv && !value) throw new CliError(`환경 변수 ${envName}에 백업 비밀번호가 없습니다`);
  return value;
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const original = rl._writeToOutput?.bind(rl);
    let hidden = false;
    rl._writeToOutput = (s) => {
      if (!hidden) original?.(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    rl.on("error", reject);
    hidden = false;
    // 질문을 보여 준 뒤부터 입력을 숨긴다
    setTimeout(() => {
      hidden = true;
    }, 0);
  });
}

async function resolvePassword(opts, { required = false, confirm = false, prompt = "백업 비밀번호: " } = {}) {
  let pw = envPassword(opts);
  if (!pw && process.stdin.isTTY && process.stdout.isTTY) {
    pw = await promptHidden(prompt);
    if (confirm) {
      const again = await promptHidden("백업 비밀번호 확인: ");
      if (again !== pw) throw new CliError("비밀번호가 서로 다릅니다");
    }
  }
  if (required && !pw) throw new CliError("암호화하려면 BACKUP_PASSWORD 환경 변수나 --password-env, 또는 터미널 입력으로 비밀번호를 지정하세요");
  return pw;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return "?";
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`;
}

function includeText(inc) {
  const parts = [];
  if (inc.env) parts.push("설정(.env)");
  if (inc.state) parts.push("상태 파일");
  if (inc.memory) parts.push("기억");
  if (inc.workspace) parts.push("작업 폴더");
  return parts.length ? parts.join(", ") : "(없음)";
}

function printCreate(r) {
  console.log("백업을 만들었습니다.");
  console.log(`  파일: ${r.archive}`);
  console.log(`  크기: ${formatBytes(r.bytes)} (내용 ${r.files}개 파일, ${r.dirs}개 폴더, ${formatBytes(r.contentBytes)})`);
  console.log(`  포함: ${includeText(r.includes)}`);
  console.log(`  암호화: ${r.encrypted ? "AES-256-GCM (복원·검사에 비밀번호 필요)" : "안 함"}`);
  console.log(`  만든 시각: ${r.createdAt}`);
  const sk = r.skipped || {};
  if (sk.symlinks || sk.special || sk.skippedDirs || sk.ignored || sk.oversize) {
    console.log(
      `  건너뜀: 링크 ${sk.symlinks || 0}개, 특수 파일 ${sk.special || 0}개, 제외 폴더 ${sk.skippedDirs || 0}개, 무시 규칙 ${sk.ignored || 0}개, 큰 파일 ${sk.oversize || 0}개`,
    );
  }
  for (const w of sk.warnings || []) console.log(`  ⚠ ${w}`);
  if (r.pruned?.removed?.length) console.log(`  보관 정리: 오래된 백업 ${r.pruned.removed.length}개 삭제`);
  if (r.includes.env) console.log("  ⚠ 백업 파일에는 디스코드 토큰 같은 비밀값(.env)이 들어 있습니다. 남에게 보내거나 공개된 곳에 두지 마세요.");
  console.log("  ※ 다른 컴퓨터에서 복원한 뒤에는 원래 컴퓨터의 봇을 끄세요. 같은 토큰으로 두 봇을 동시에 켜면 같은 메시지에 두 번 답합니다.");
}

function printVerify(r) {
  console.log("백업 검사를 통과했습니다.");
  console.log(`  파일: ${r.archive}`);
  console.log(`  만든 시각: ${r.createdAt} (원본 OS: ${(r.source && r.source.platform) || "?"})`);
  console.log(`  포함: ${includeText(r.includes)}`);
  console.log(`  암호화: ${r.encrypted ? "AES-256-GCM" : "안 함"}`);
  console.log(`  내용: ${r.files}개 파일, ${r.dirs}개 폴더, ${formatBytes(r.contentBytes)}`);
}

function printRestore(r) {
  console.log("백업에서 복원했습니다.");
  console.log(`  백업 파일: ${r.archive} (만든 시각: ${r.createdAt})`);
  console.log(`  봇 폴더: ${r.target.botDir}`);
  console.log(`  작업 폴더: ${r.target.workingDir}`);
  console.log(`  기억 폴더: ${r.target.memoryDir}`);
  console.log(`  상태 폴더: ${r.target.stateDir}`);
  console.log(`  복원: ${r.files}개 파일, ${r.dirs}개 폴더 (${formatBytes(r.contentBytes)})`);
  if (r.envWritten) {
    const keys = r.envUpdatedKeys && r.envUpdatedKeys.length ? ` (바뀐 키: ${r.envUpdatedKeys.join(", ")})` : "";
    console.log(`  설정(.env): 씀${keys}`);
  } else if (r.needsEnv) {
    console.log("  설정(.env): 없음");
  } else {
    console.log("  설정(.env): 그대로 둠");
  }
  if (r.preRestoreDir) console.log(`  덮어쓰기 전 기존 파일 보관: ${r.preRestoreDir}`);
  if (r.dependencies) {
    const d = r.dependencies;
    if (d.installed) console.log("  패키지: 설치함 (npm install)");
    else if (d.skipped && d.reason === "no-install") console.log("  패키지: 설치 건너뜀 (--no-install)");
    else if (d.skipped && d.reason === "already-installed") console.log("  패키지: 이미 설치돼 있음");
    else if (d.skipped) console.log("  패키지: package.json이 없어 건너뜀");
    if (d.error) console.log(`  ⚠ 패키지 설치 실패: ${d.error}`);
  }
  for (const w of r.warnings || []) console.log(`  ⚠ ${w}`);
  console.log("  ※ 같은 디스코드 토큰으로 두 컴퓨터에서 봇을 동시에 켜지 마세요.");
  console.log("  다음: 봇을 켜려면 manage 스크립트에서 켜기 (Linux: ./manage.sh start · Windows: manage.bat start)");
}

function printList(r) {
  console.log(`백업 폴더: ${r.backupDir}`);
  if (!r.archives.length) {
    console.log("백업 파일이 없습니다.");
    return;
  }
  for (const a of r.archives) {
    const when = new Date(a.mtime * 1000).toISOString();
    console.log(`  ${path.basename(a.archive)}  ${formatBytes(a.bytes)}  ${when}${a.encrypted ? "  [암호화]" : ""}`);
  }
}

function printPrune(r) {
  console.log(`${r.dryRun ? "[미리보기] " : ""}백업 보관 정리: 삭제 ${r.removed.length}개 · 유지 ${r.kept.length}개 (${r.backupDir})`);
  for (const x of r.removed) console.log(`  - ${x.name}  ${formatBytes(x.bytes)}  (${x.reason})`);
}

function stripVerifyManifest(r) {
  const { manifest, ...rest } = r;
  return rest;
}

function installDependencies(botDir, { quiet }) {
  if (fs.existsSync(path.join(botDir, "node_modules", "discord.js"))) {
    return { installed: false, skipped: true, reason: "already-installed" };
  }
  if (!fs.existsSync(path.join(botDir, "package.json"))) {
    return { installed: false, skipped: true, reason: "no-package-json" };
  }
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = ["install", "--no-audit", "--no-fund", "--no-package-lock"];
  const r = spawnSync(npm, args, {
    cwd: botDir,
    encoding: "utf8",
    shell: process.platform === "win32",
    timeout: 600000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!quiet) {
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
  }
  if (r.error) return { installed: false, skipped: false, error: `npm install 을 실행하지 못했습니다: ${r.error.message}` };
  if (r.status !== 0) {
    const tail = `${r.stderr || r.stdout || ""}`.trim().split(/\r?\n/).slice(-3).join(" / ");
    return { installed: false, skipped: false, error: `npm install 이 실패했습니다 (종료 코드 ${r.status})${tail ? `: ${tail}` : ""}` };
  }
  // 다음 설정/업데이트 도우미가 패키지가 맞는지 견줄 수 있게 표시를 남긴다 (best effort)
  try {
    fs.copyFileSync(path.join(botDir, "package.json"), path.join(botDir, "node_modules", ".bot-package.json"));
  } catch {
    // node_modules가 안 생겼으면 다음에 다시 설치할 뿐이다
  }
  return { installed: true, skipped: false };
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  const command = argv[0];
  if (!["create", "verify", "restore", "list", "prune"].includes(command)) throw new CliError(`알 수 없는 명령: ${command}`);
  const opts = parseOptions(argv.slice(1));
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const botDir = opts.botDir ? path.resolve(process.cwd(), opts.botDir) : defaultBotDir();
  const want = (n) => {
    if (opts._.length !== n) throw new CliError(`${command} 명령에는 경로 ${n}개가 필요합니다\n\n${USAGE}`);
  };

  if (command === "create") {
    want(0);
    if (opts.workingDir !== undefined || opts.memoryDir !== undefined || opts.stateDir !== undefined) {
      throw new CliError("create 명령에는 --working-dir / --memory-dir / --state-dir 를 쓸 수 없습니다 (restore 전용)");
    }
    const keep = opts.keep !== undefined ? intOpt("--keep", opts.keep) : DEFAULT_BACKUP_KEEP;
    const maxAgeDays = opts.maxAgeDays !== undefined ? intOpt("--max-age-days", opts.maxAgeDays) : DEFAULT_BACKUP_MAX_AGE_DAYS;
    const maxFileMB = intOpt("--max-file-mb", opts.maxFileMb);
    const password = opts.encrypt ? await resolvePassword(opts, { required: true, confirm: true, prompt: "새 백업 비밀번호: " }) : "";
    const r = await createBackup({
      botDir,
      out: opts.out,
      force: !!opts.force,
      env: !opts.noEnv,
      state: !opts.noState,
      memory: !opts.noMemory,
      workspace: !opts.noWorkspace,
      password,
      keep,
      maxAgeDays,
      ignoreFile: opts.ignoreFile,
      maxFileBytes: maxFileMB === undefined ? undefined : maxFileMB * 1024 * 1024,
    });
    if (opts.json) console.log(JSON.stringify(r, null, 2));
    else printCreate(r);
    return 0;
  }

  if (command === "verify") {
    want(1);
    const archive = path.resolve(process.cwd(), opts._[0]);
    const password = (await isEncryptedBackup(archive)) ? await resolvePassword(opts, { required: true, prompt: "백업 비밀번호: " }) : "";
    const r = await verifyBackup(archive, { password });
    if (opts.json) console.log(JSON.stringify(stripVerifyManifest(r), null, 2));
    else printVerify(r);
    return 0;
  }

  if (command === "restore") {
    want(1);
    const archive = path.resolve(process.cwd(), opts._[0]);
    const password = (await isEncryptedBackup(archive)) ? await resolvePassword(opts, { required: true, prompt: "백업 비밀번호: " }) : "";
    const r = await restoreBackup(archive, {
      botDir,
      force: !!opts.force,
      workingDir: opts.workingDir,
      memoryDir: opts.memoryDir,
      stateDir: opts.stateDir,
      allowRunning: !!opts.allowRunning,
      password,
    });
    let code = 0;
    if (!opts.noInstall) {
      r.dependencies = installDependencies(r.target.botDir, { quiet: !!opts.json });
      if (r.dependencies.error) code = 1;
    } else {
      r.dependencies = { installed: false, skipped: true, reason: "no-install" };
    }
    if (opts.json) console.log(JSON.stringify(r, null, 2));
    else printRestore(r);
    if (r.dependencies.error) console.error(`[오류] ${r.dependencies.error}`);
    return code;
  }

  if (command === "prune") {
    want(0);
    const keep = opts.keep !== undefined ? intOpt("--keep", opts.keep) : 0;
    const maxAgeDays = opts.maxAgeDays !== undefined ? intOpt("--max-age-days", opts.maxAgeDays) : 0;
    const r = await pruneBackups({ botDir, keep, maxAgeDays, dryRun: !!opts.dryRun });
    if (opts.json) console.log(JSON.stringify(r, null, 2));
    else printPrune(r);
    return 0;
  }

  // list
  want(0);
  const r = await listBackups({ botDir });
  if (opts.json) console.log(JSON.stringify(r, null, 2));
  else printList(r);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    if (err instanceof CliError) {
      console.error(`[오류] ${err.message}`);
      process.exitCode = 2;
    } else if (err instanceof BackupError) {
      console.error(`[오류] ${err.message}`);
      process.exitCode = err.code && Number.isInteger(err.code) && err.code >= 1 && err.code <= 125 ? err.code : 1;
    } else {
      console.error(`[오류] ${err && err.message ? err.message : err}`);
      process.exitCode = 1;
    }
  },
);
