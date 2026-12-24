// 가짜 Claude 스크립트를 봇이 실행할 수 있는 실행 파일로 준비한다.
// macOS·Linux: 스크립트를 그대로 실행 (첫 줄의 #!/usr/bin/env node)
// 윈도우: 봇은 .cmd/.bat을 실행하지 않으므로, Node의 단일 실행 파일(--build-sea, Node 25.5 이상)로 묶는다.
//         한 번 만든 것은 임시 폴더에 두고 다시 쓴다 (스크립트나 Node 버전이 바뀌면 새로 만든다).
// 만들 수 없으면 null을 돌려준다 (부르는 쪽에서 시험을 건너뛴다).
// 윈도우에서 FAKE_BIN_DIR이 있으면 직접 묶지 않고, 미리 묶어 둔 그 폴더의 <이름>.exe를 쓴다 (없으면 null).
//         Node 25.5 미만이라 직접 묶을 수 없는 자동 확인에서, 워크플로가 묶어 넘겨준다 (.github/workflows/windows-check.yml).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

export function fakeClaudeBin(name = "fake-claude-script.cjs", { env = process.env, platform = process.platform } = {}) {
  if (platform === "win32" && env.FAKE_BIN_DIR) {
    const ready = path.join(env.FAKE_BIN_DIR, `${path.basename(name, ".cjs")}.exe`);
    return fs.existsSync(ready) ? ready : null;
  }
  const src = new URL(`./${name}`, import.meta.url);
  const code = fs.readFileSync(src);
  const hash = createHash("sha1").update(code).update(process.version).digest("hex").slice(0, 12);
  const dir = path.join(os.tmpdir(), "claude-bot-fake");
  fs.mkdirSync(dir, { recursive: true });

  if (platform !== "win32") {
    const file = path.join(dir, `${hash}-${name}`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, code, { mode: 0o755 });
    return file;
  }

  const exe = path.join(dir, `${hash}.exe`);
  if (fs.existsSync(exe)) return exe;
  const work = fs.mkdtempSync(path.join(dir, "build-"));
  try {
    fs.writeFileSync(path.join(work, "main.cjs"), code);
    fs.writeFileSync(
      path.join(work, "sea.json"),
      JSON.stringify({ main: "main.cjs", output: "fake.exe", disableExperimentalSEAWarning: true }),
    );
    const r = spawnSync(process.execPath, ["--build-sea", "sea.json"], { cwd: work, encoding: "utf8", windowsHide: true });
    const built = path.join(work, "fake.exe");
    if (r.status !== 0 || !fs.existsSync(built)) return null;
    fs.renameSync(built, exe);
    return exe;
  } catch {
    // 다른 시험이 같은 파일을 먼저 만들어 두었으면 그것을 쓴다
    return fs.existsSync(exe) ? exe : null;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
