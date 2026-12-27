// 서버급 백업 시험: SHA-256 곁파일, 동시 실행 잠금, 전체 용량 보관 정책, S3 호환 원격 업로드, 자동 백업 상태.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createBackup, verifyBackup, restoreBackup, pruneBackups, createBackupScheduler } from "../tools/backup-core.mjs";
import { resolveRemoteConfig, buildS3ObjectUrl, signS3Request, uploadBackupToS3 } from "../tools/backup-remote.mjs";
import { backupReport } from "../backup-report.js";

const repo = path.resolve(import.meta.dirname, "..");
const tool = path.join(repo, "tools", "backup.mjs");
const SECRET = "server-grade-secret-DO-NOT-PRINT-1234567890";
const TOTP = "JBSWY3DPEHPK3PXP";
const S3_SECRET = "s3-secret-key-DO-NOT-PRINT-abcdef123456";
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function mktemp() {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "op-server-backup-")));
}
function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8", timeout: 120_000, ...opts });
  const stdout = r.stdout || "";
  const stderr = r.stderr || "";
  return { status: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}
function runAsync(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tool, ...args], { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ status: code, stdout, stderr, out: `${stdout}${stderr}` }));
  });
}

/** 임시 봇 폴더: .env, 상태 파일, 기억, 작업 폴더. */
function makeSource(root, name = "src-bot", envExtra = []) {
  const bot = path.join(root, name);
  const ws = path.join(bot, "ws");
  const mem = path.join(bot, "mem");
  const state = path.join(bot, "state");
  fs.mkdirSync(path.join(ws, "sub"), { recursive: true });
  fs.mkdirSync(mem, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(bot, ".env"),
    [
      `DISCORD_BOT_TOKEN=${SECRET}`,
      `TOTP_SECRET=${TOTP}`,
      "AGENT_BACKEND=local",
      "WORKING_DIR=ws",
      "LOCAL_MEMORY_DIR=mem",
      "STATE_DIR=state",
      ...envExtra,
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(ws, "hello.txt"), "hello\n");
  fs.writeFileSync(path.join(ws, "sub", "data.txt"), "data\n");
  fs.writeFileSync(path.join(mem, "note.md"), "memory\n");
  for (const f of ["sessions.json", "lock.json", "audit.log", "audit.key", "audit-integrity.json", "backup.json"]) {
    fs.writeFileSync(path.join(state, f), `${f}\n`);
  }
  return { bot, ws, mem, state };
}

test("서버급 백업: SHA-256 곁파일을 만들고 원본이 바뀌면 검사·복원을 거부한다", () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const archive = path.join(root, "checksum.tar.gz");
    const r = run(["create", "--bot-dir", src.bot, "--out", archive, "--keep", "0", "--max-age-days", "0"]);
    assert.equal(r.status, 0, r.out);
    const sidecar = `${archive}.sha256`;
    assert.ok(fs.existsSync(sidecar), "곁파일 생성");
    const actual = sha256(fs.readFileSync(archive));
    assert.equal(fs.readFileSync(sidecar, "utf8").trim(), `${actual}  ${path.basename(archive)}`);
    assert.match(r.out, new RegExp(`SHA-256: ${actual}`));
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOTP));

    let v = run(["verify", archive, "--json"]);
    assert.equal(v.status, 0, v.out);
    const json = JSON.parse(v.stdout);
    assert.equal(json.archiveSha256, actual);
    assert.equal(json.checksumVerified, true);
    assert.equal(json.checksumFile, sidecar);
    assert.ok(!v.stdout.includes(SECRET));

    // 내용을 바꾸면 매니페스트 해시가 아니라 곁파일 SHA-256에서 먼저 걸린다
    fs.appendFileSync(archive, Buffer.from("tampered"));
    v = run(["verify", archive]);
    assert.equal(v.status, 1, v.out);
    assert.match(v.out, /SHA-256이 체크섬 파일과 다릅니다/);
    const dst = path.join(root, "dst-tampered");
    fs.mkdirSync(dst);
    const restored = run(["restore", archive, "--bot-dir", dst, "--no-install"]);
    assert.equal(restored.status, 1, restored.out);
    assert.match(restored.out, /SHA-256이 체크섬 파일과 다릅니다/);
    assert.deepEqual(fs.readdirSync(dst), [], "체크섬이 맞지 않으면 아무것도 쓰지 않음");

    // 곁파일 형식이 깨져도 통과시키지 않는다
    fs.writeFileSync(sidecar, "not-a-checksum\n");
    const badSidecar = path.join(root, "bad-sidecar.tar.gz");
    const r2 = run(["create", "--bot-dir", src.bot, "--out", badSidecar, "--keep", "0", "--max-age-days", "0"]);
    assert.equal(r2.status, 0, r2.out);
    fs.writeFileSync(`${badSidecar}.sha256`, "not-a-checksum\n");
    v = run(["verify", badSidecar]);
    assert.equal(v.status, 1, v.out);
    assert.match(v.out, /체크섬 파일의 형식이 올바르지 않습니다/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("서버급 백업: 같은 백업 폴더에서 동시에 실행하지 않도록 잠그고 오래된 잠금은 회수한다", async () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const backupDir = path.join(src.bot, "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    const lockPath = path.join(backupDir, ".operionyx-backup.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: "other" }));
    await assert.rejects(
      () => createBackup({ botDir: src.bot, keep: 0, maxAgeDays: 0 }),
      /다른 백업이 이미 진행 중입니다/,
    );
    assert.ok(fs.existsSync(lockPath), "살아 있는 남의 잠금은 지우지 않음");

    // 6시간보다 오래된 잠금은 회수하고 백업을 마친 뒤 자기 잠금도 푼다
    const old = new Date(Date.now() - 7 * 3600_000);
    fs.utimesSync(lockPath, old, old);
    const r = await createBackup({ botDir: src.bot, keep: 0, maxAgeDays: 0 });
    assert.equal(r.action, "create");
    assert.ok(fs.existsSync(r.archive));
    assert.equal(fs.existsSync(lockPath), false, "성공하면 잠금을 풀어 둔다");

    const backups = fs.readdirSync(backupDir).filter((n) => n.endsWith(".tar.gz"));
    assert.equal(backups.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("서버급 백업: 전체 용량 제한은 가장 최근 백업을 남기고 오래된 것부터 정리한다 (곁파일도 함께)", async () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const made = [];
    for (let i = 0; i < 3; i++) made.push(await createBackup({ botDir: src.bot, keep: 0, maxAgeDays: 0 }));
    const backupDir = path.join(src.bot, "backups");
    const names = fs.readdirSync(backupDir).filter((n) => n.endsWith(".tar.gz"));
    assert.equal(names.length, 3);
    const newestToOldest = [...made].sort((a, b) => b.bytes - a.bytes || 0);
    // mtime을 확실히 다르게 둔다: 가장 최근 = made[2], 그다음 made[1], 가장 오래 = made[0]
    const now = Date.now();
    made.forEach((m, i) => {
      const t = new Date(now - (3 - i) * 60_000);
      fs.utimesSync(m.archive, t, t);
    });
    for (const m of made) {
      assert.ok(fs.existsSync(m.checksumFile), "곁파일 존재");
    }
    const twoNewestBytes = made[1].bytes + made[2].bytes;
    const pruned = await pruneBackups({ botDir: src.bot, maxTotalBytes: twoNewestBytes });
    assert.equal(pruned.removed.length, 1, "가장 오래된 하나만 정리");
    assert.equal(pruned.removed[0].archive, made[0].archive);
    assert.match(pruned.removed[0].reason, /size/);
    assert.equal(fs.existsSync(made[0].archive), false);
    assert.equal(fs.existsSync(made[0].checksumFile), false, "지운 백업의 곁파일도 함께 지움");
    assert.ok(fs.existsSync(made[1].archive) && fs.existsSync(made[2].archive));

    // 제한이 가장 최근 백업 하나보다 작아도 가장 최근 백업은 지우지 않는다
    const tiny = await pruneBackups({ botDir: src.bot, maxTotalBytes: 1 });
    assert.equal(tiny.kept.length, 1, "가장 최근 하나는 남김");
    assert.equal(tiny.kept[0].archive, made[2].archive);
    assert.ok(fs.existsSync(made[2].archive));
    assert.equal(fs.readdirSync(backupDir).filter((n) => n.endsWith(".tar.gz")).length, 1);

    // 방금 만든 백업도 전체 용량 제한 때문에 사라지지 않는다
    const newest = await createBackup({ botDir: src.bot, keep: 0, maxAgeDays: 0, maxTotalBytes: 1 });
    assert.ok(fs.existsSync(newest.archive), "새로 만든 백업은 남아 있음");
    assert.ok(newest.pruned.removed.some((x) => x.archive === made[2].archive), "이전 백업은 용량 초과로 정리");
    assert.ok(fs.readdirSync(backupDir).filter((n) => n.endsWith(".tar.gz")).length === 1);
    assert.ok(newestToOldest.length === 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("서버급 백업: S3 호환 설정·SigV4 서명·암호화 강제·재시도와 비밀값 비노출", async () => {
  assert.equal(resolveRemoteConfig({}), null);
  assert.throws(() => resolveRemoteConfig({ BACKUP_S3_BUCKET: "b", BACKUP_S3_ENDPOINT: "ftp://example.com" }), /https/);
  assert.throws(() => resolveRemoteConfig({ BACKUP_S3_BUCKET: "b", BACKUP_S3_ENDPOINT: "http://s3.example.com" }), /https/);
  assert.throws(() => resolveRemoteConfig({ BACKUP_S3_BUCKET: "bad bucket!", BACKUP_S3_ENDPOINT: "https://s3.example.com" }), /BACKUP_S3_BUCKET/);
  assert.throws(() => resolveRemoteConfig({ BACKUP_S3_BUCKET: "bkt", BACKUP_S3_ENDPOINT: "https://s3.example.com", BACKUP_S3_PREFIX: "../x" }), /PREFIX/);
  const aws = resolveRemoteConfig({
    BACKUP_S3_BUCKET: "my-bucket", BACKUP_S3_ACCESS_KEY: "AKIAIOSFODNN7EXAMPLE", BACKUP_S3_SECRET_KEY: S3_SECRET,
  });
  assert.equal(aws.endpoint, "https://s3.us-east-1.amazonaws.com");
  assert.equal(aws.prefix, "operionyx/");
  assert.equal(aws.pathStyle, false);
  const minio = resolveRemoteConfig({
    BACKUP_S3_BUCKET: "my-bucket", BACKUP_S3_ENDPOINT: "http://127.0.0.1:9000/", BACKUP_S3_PREFIX: "/nightly",
    BACKUP_S3_ACCESS_KEY: "key", BACKUP_S3_SECRET_KEY: "secret",
  });
  assert.equal(minio.pathStyle, true);
  assert.equal(minio.prefix, "/nightly");

  const u1 = buildS3ObjectUrl({ endpoint: "https://s3.example.com", bucket: "b", pathStyle: true }, "a/한글 파일.txt");
  assert.equal(u1.href, "https://s3.example.com/b/a/%ED%95%9C%EA%B8%80%20%ED%8C%8C%EC%9D%BC.txt");
  const u2 = buildS3ObjectUrl({ endpoint: "https://s3.us-east-1.amazonaws.com", bucket: "my-bucket", pathStyle: false }, "operionyx/x.tar.gz.enc");
  assert.equal(u2.host, "my-bucket.s3.us-east-1.amazonaws.com");
  assert.equal(u2.pathname, "/operionyx/x.tar.gz.enc");

  const signed = signS3Request({
    method: "PUT", url: u2.href, headers: { "content-type": "application/octet-stream" },
    payloadHash: "a".repeat(64), accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: S3_SECRET,
    region: "us-east-1", now: new Date("2026-12-27T00:00:00Z"),
  });
  assert.equal(signed["x-amz-date"], "20261227T000000Z");
  assert.equal(signed.host, "my-bucket.s3.us-east-1.amazonaws.com");
  assert.match(signed.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261227\/us-east-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/);
  assert.ok(signed.authorization.includes("content-type;host;x-amz-content-sha256;x-amz-date"));
  assert.ok(!JSON.stringify(signed).includes(S3_SECRET), "서명 결과에 비밀 키가 없음");
  const signed2 = signS3Request({
    method: "PUT", url: u2.href, headers: { "content-type": "application/octet-stream" },
    payloadHash: "a".repeat(64), accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: S3_SECRET,
    region: "us-east-1", now: new Date("2026-12-27T00:00:00Z"),
  });
  assert.deepEqual(signed, signed2, "같은 입력이면 같은 서명");

  const dir = path.join(mktemp(), "remote");
  fs.mkdirSync(dir, { recursive: true });
  try {
    const plain = path.join(dir, "operionyx-backup-20261227T000000Z.tar.gz");
    fs.writeFileSync(plain, "plain-backup");
    const calls = [];
    const fakeOk = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, headers: new Headers({ etag: '"etag-1"' }), text: async () => "" };
    };
    const baseCfg = {
      endpoint: "https://s3.example.com", region: "us-east-1", bucket: "bkt", prefix: "operionyx/",
      accessKey: "ACCESSKEY123", secretKey: S3_SECRET, pathStyle: true, allowUnencrypted: false,
    };
    await assert.rejects(() => uploadBackupToS3(plain, baseCfg, { fetchImpl: fakeOk }), /암호화된 백업만/);
    assert.equal(calls.length, 0, "암호화하지 않은 백업은 올리지 않음");

    const enc = path.join(dir, "operionyx-backup-20261227T000001Z.tar.gz.enc");
    fs.writeFileSync(enc, Buffer.from("encrypted-bytes"));
    const up = await uploadBackupToS3(enc, baseCfg, { fetchImpl: fakeOk, sha256: sha256(fs.readFileSync(enc)) });
    assert.equal(up.ok, true);
    assert.equal(up.bucket, "bkt");
    assert.equal(up.key, "operionyx/operionyx-backup-20261227T000001Z.tar.gz.enc");
    assert.equal(up.location, `s3://bkt/${up.key}`);
    assert.equal(up.etag, "etag-1");
    assert.ok(!JSON.stringify(up).includes(S3_SECRET));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.method, "PUT");
    assert.equal(calls[0].url, "https://s3.example.com/bkt/operionyx/operionyx-backup-20261227T000001Z.tar.gz.enc");
    assert.equal(calls[0].init.headers["x-amz-meta-sha256"], sha256(fs.readFileSync(enc)));
    assert.equal(calls[0].init.headers["x-amz-meta-encrypted"], "true");
    assert.ok(!JSON.stringify(calls[0].init.headers).includes(S3_SECRET), "요청 헤더에 비밀 키 원문이 없음");
    assert.deepEqual(Buffer.from(calls[0].init.body), fs.readFileSync(enc));

    await assert.rejects(
      () => uploadBackupToS3(enc, baseCfg, { fetchImpl: fakeOk, sha256: "0".repeat(64) }),
      /SHA-256이 일치하지 않습니다/,
    );
    const allowPlain = await uploadBackupToS3(plain, { ...baseCfg, allowUnencrypted: true }, { fetchImpl: fakeOk });
    assert.equal(allowPlain.ok, true);

    // 503은 다시 시도하고 200이면 성공, 403은 다시 시도하지 않는다
    let n = 0;
    const flaky = async () => {
      n += 1;
      if (n === 1) return { ok: false, status: 503, headers: new Headers(), text: async () => "busy" };
      return { ok: true, status: 200, headers: new Headers(), text: async () => "" };
    };
    const retried = await uploadBackupToS3(enc, baseCfg, { fetchImpl: flaky, retryDelayMs: 0 });
    assert.equal(retried.ok, true);
    assert.equal(n, 2);
    let m = 0;
    const denied = async () => {
      m += 1;
      return { ok: false, status: 403, headers: new Headers(), text: async () => "denied" };
    };
    await assert.rejects(() => uploadBackupToS3(enc, baseCfg, { fetchImpl: denied, retryDelayMs: 0 }), /HTTP 403/);
    assert.equal(m, 1, "403은 다시 시도하지 않음");
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
});

test("서버급 백업: CLI가 S3 호환 저장소에 암호화 백업을 올리고 결과를 비밀값 없이 보고한다", { timeout: 60_000 }, async () => {
  const root = mktemp();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(200, { ETag: '"ok-etag"' });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const src = makeSource(root, "src-bot", [
      `BACKUP_S3_ENDPOINT=http://127.0.0.1:${port}`,
      "BACKUP_S3_REGION=us-east-1",
      "BACKUP_S3_BUCKET=live-test-bucket",
      "BACKUP_S3_PREFIX=operionyx/",
      "BACKUP_S3_ACCESS_KEY=TESTACCESSKEY",
      `BACKUP_S3_SECRET_KEY=${S3_SECRET}`,
    ]);
    const archive = path.join(root, "remote-backup.tar.gz.enc");
    const baseEnv = { ...process.env, BACKUP_PASSWORD: "remote-pass-DO-NOT-PRINT-9876" };

    // 암호화하지 않으면 원격으로 올리지 않고 1로 끝난다 (로컬 백업 파일은 만들어짐)
    let r = await runAsync(["create", "--bot-dir", src.bot, "--out", path.join(root, "plain-remote.tar.gz"), "--keep", "0", "--max-age-days", "0"], { env: { ...process.env } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /원격\(S3\) 업로드 실패/);
    assert.match(r.out, /암호화된 백업만/);
    assert.equal(requests.length, 0, "평문은 서버에 요청하지 않음");

    r = await runAsync(["create", "--bot-dir", src.bot, "--out", archive, "--encrypt", "--keep", "0", "--max-age-days", "0"], { env: baseEnv });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /원격\(S3\): 완료 \(s3:\/\/live-test-bucket\/operionyx\//);
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOTP) && !r.out.includes(S3_SECRET) && !r.out.includes("remote-pass-DO-NOT-PRINT-9876"));
    assert.equal(requests.length, 1);
    const sent = requests[0];
    assert.equal(sent.method, "PUT");
    assert.equal(sent.url, `/live-test-bucket/operionyx/${path.basename(archive)}`);
    assert.match(String(sent.headers.authorization), /^AWS4-HMAC-SHA256 Credential=TESTACCESSKEY\//);
    assert.equal(sent.headers["x-amz-content-sha256"], sha256(fs.readFileSync(archive)));
    assert.equal(sha256(sent.body), sha256(fs.readFileSync(archive)), "올라간 본문이 백업 파일과 같음");
    assert.ok(!JSON.stringify(sent.headers).includes(S3_SECRET));

    // --no-remote를 붙이면 원격 설정이 있어도 올리지 않는다
    r = await runAsync(
      ["create", "--bot-dir", src.bot, "--out", path.join(root, "no-remote.tar.gz.enc"), "--encrypt", "--no-remote", "--keep", "0", "--max-age-days", "0"],
      { env: baseEnv },
    );
    assert.equal(r.status, 0, r.out);
    assert.equal(requests.length, 1);
    assert.ok(!r.out.includes("원격(S3)"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("서버급 백업: 자동 백업 상태와 보고 카드에 SHA-256·용량 기준·오프사이트 결과를 남긴다", async () => {
  let now = Date.parse("2026-12-27T00:00:00.000Z");
  const state = {};
  const logs = [];
  const notes = [];
  let calls = 0;
  const scheduler = createBackupScheduler({
    run: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          archive: "/tmp/operionyx-backup-20261227T000000Z.tar.gz.enc", bytes: 2048, encrypted: true, sha256: "b".repeat(64),
          files: 12, dirs: 2, contentBytes: 1024, createdAt: "2026-12-27T00:00:00.000Z", includes: { env: true, state: true },
          pruned: { kept: [{}], removed: [{ name: "old.tar.gz", reason: "size" }] },
          remote: { ok: false, error: "S3 HTTP 503" },
        };
      }
      return {
        archive: "/tmp/operionyx-backup-20261228T000000Z.tar.gz.enc", bytes: 4096, encrypted: true, sha256: "c".repeat(64),
        files: 13, dirs: 2, contentBytes: 2048, createdAt: "2026-12-28T00:00:00.000Z", includes: { env: true, state: true },
        pruned: { kept: [{}], removed: [] },
        remote: { ok: true, bucket: "bkt", key: "operionyx/operionyx-backup-20261228T000000Z.tar.gz.enc" },
      };
    },
    notify: async (x) => notes.push(x),
    log: (level, msg) => logs.push([level, msg]),
    state,
    saveState: () => {},
    now: () => now,
    intervalHours: 24,
  });
  let r = await scheduler();
  assert.equal(r.ok, true);
  assert.equal(state.lastSha256, "b".repeat(64));
  assert.equal(state.lastRemoteOk, false);
  assert.equal(state.lastRemote, "");
  assert.equal(state.lastRemoteError, "S3 HTTP 503");
  assert.ok(logs.some(([l, m]) => l === "warn" && /원격 업로드 실패/.test(m)));
  const failedCard = backupReport({
    ok: true, result: notes[0].result, state: { lastAt: state.lastAt, lastRemoteOk: false, lastRemoteError: "S3 HTTP 503" },
    intervalHours: 24, keep: 7, maxAgeDays: 30, maxTotalBytes: 100 * 1024 * 1024, now: new Date(now),
  });
  const failedText = String(failedCard);
  assert.match(failedText, new RegExp(`SHA-256: ${"b".repeat(64)}`));
  assert.match(failedText, /무결성: 생성 직후 검사 통과/);
  assert.match(failedText, /old\.tar\.gz \(전체 용량 초과\)/);
  assert.match(failedText, /보관 기준: 최근 7개 · 30일 · 전체 최대 100\.00MB/);
  assert.match(failedText, /오프사이트: 실패 — S3 HTTP 503/);
  assert.ok(!failedText.includes("/tmp/"), "전체 경로는 노출하지 않음");

  now += 24 * 3600_000;
  r = await scheduler();
  assert.equal(r.ok, true);
  assert.equal(state.lastRemoteOk, true);
  assert.equal(state.lastRemote, "bkt/operionyx/operionyx-backup-20261228T000000Z.tar.gz.enc");
  assert.equal(state.lastRemoteError, "");
  const okText = String(backupReport({
    ok: true, result: notes[1].result, state: { lastAt: state.lastAt }, intervalHours: 24, keep: 7, maxAgeDays: 30, maxTotalBytes: 100 * 1024 * 1024, now: new Date(now),
  }));
  assert.match(okText, /오프사이트: 완료 \(bkt\/operionyx\/operionyx-backup-20261228T000000Z\.tar\.gz\.enc\)/);
  const noRemote = String(backupReport({ ok: true, result: { ...notes[1].result, remote: null }, state: {}, now: new Date(now) }));
  assert.match(noRemote, /오프사이트: 설정 안 함/);
});

test("서버급 백업: verify/restore 함수도 곁파일 체크섬을 확인한다", async () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const archive = path.join(root, "fn.tar.gz");
    const made = await createBackup({ botDir: src.bot, out: archive, keep: 0, maxAgeDays: 0 });
    const v = await verifyBackup(archive);
    assert.equal(v.checksumVerified, true);
    assert.equal(v.archiveSha256, made.sha256);
    const dst = path.join(root, "dst-fn");
    fs.mkdirSync(dst);
    fs.appendFileSync(archive, "x");
    await assert.rejects(() => verifyBackup(archive), /SHA-256이 체크섬 파일과 다릅니다/);
    await assert.rejects(() => restoreBackup(archive, { botDir: dst }), /SHA-256이 체크섬 파일과 다릅니다/);
    assert.deepEqual(fs.readdirSync(dst), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
