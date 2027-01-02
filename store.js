// SQLite 저장 계층: 검토 이력(review_history)·감시 등록부(watches)·전달 기록(idempotency)을 내장 SQLite에 저장.
// Node 22.13+에서는 node:sqlite를 쓰고, 그보다 낮으면 기존 JSON 저장으로 폴백한다.
// 학습(learning.json)은 이 계층 범위 밖이다 — 기존 그대로 둔다.
// SQLite 핸들은 작업마다 열고 닫는다: 윈도우에서는 열린 핸들이 폴더 정리(rmSync)를 EPERM으로 막기 때문.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** 내장 SQLite를 불러온다. 없으면(null) — Node 20에서는 모듈 자체가 없어서 예외가 난다. */
function loadSqlite() {
  try {
    const m = require("node:sqlite");
    return m && typeof m.DatabaseSync === "function" ? m : null;
  } catch {
    return null;
  }
}

/** tmp를 file 자리로 옮긴다 (bot.js의 replaceFile 관례: 잠깐 쉬며 재시도, 그래도 안 되면 덮어쓰기). */
function replaceFile(tmp, file, tries = 5) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e;
      if (i >= tries) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (i + 1));
    }
  }
  fs.copyFileSync(tmp, file);
  fs.rmSync(tmp, { force: true });
}

/** JSON 저장: tmp에 쓰고 원래 자리로 옮긴다 (bot.js의 saveJson 관례). */
function saveJsonFile(file, data) {
  const tmp = file.replace(/\.json$/, "") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  replaceFile(tmp, file);
}

/** JSON 읽기: 없으면 def, 깨졌으면 .broken-*로 남겨 두고 def (bot.js의 loadJson 관례). */
function loadJsonFile(file, def, log, name) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return def;
    throw e;
  }
  try {
    const data = JSON.parse(text);
    if (data !== null && typeof data === "object" && Array.isArray(data) === Array.isArray(def)) return data;
  } catch {
    // 아래에서 남겨 둔다
  }
  const kept = `${file}.broken-${Date.now()}`;
  try {
    fs.writeFileSync(kept, text, { encoding: "utf8", mode: 0o600 });
  } catch {
    // 남겨 두기 실패해도 진행은 한다
  }
  if (log) log.error?.(`${name} 파일이 깨져 있어서 ${path.basename(kept)}(으)로 남겨 두고 새로 시작함`);
  return def;
}

/** 검토 이력 저장 한도 (bot.js 관례와 같음). */
export const REVIEW_CAP = 200;
/** 완료된 전달 기록을 이만큼 보관한다. 그보다 오래된 기록은 읽을 때 걷어낸다 (저장이 계속 부풀지 않게). */
export const DELIVERY_RECORD_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** STATE_DIR 안의 SQLite 파일 이름. */
export const STORE_DB_NAME = "state.db";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS review_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entry TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS watches (
  key TEXT PRIMARY KEY,
  entry TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency (
  job_id TEXT PRIMARY KEY,
  entry TEXT NOT NULL
);
`;

/** JSON 폴백 저장: 기존 review.json·watches.json·deliveries.json 파일을 그대로 쓴다 (Node 20 등 SQLite가 없는 곳). */
function makeJsonStore({ stateDir, log }) {
  const reviewFile = path.join(stateDir, "review.json");
  const watchesFile = path.join(stateDir, "watches.json");
  const deliveriesFile = path.join(stateDir, "deliveries.json");
  return {
    kind: "json",
    loadReview() {
      const h = loadJsonFile(reviewFile, [], log, "review.json");
      return Array.isArray(h) ? h.slice(-REVIEW_CAP) : [];
    },
    saveReview(list) {
      saveJsonFile(reviewFile, (Array.isArray(list) ? list : []).slice(-REVIEW_CAP));
    },
    loadWatches() {
      const w = loadJsonFile(watchesFile, {}, log, "watches.json");
      return w !== null && typeof w === "object" && !Array.isArray(w) ? w : {};
    },
    saveWatches(obj) {
      saveJsonFile(watchesFile, obj !== null && typeof obj === "object" && !Array.isArray(obj) ? obj : {});
    },
    loadDeliveries() {
      const all = loadJsonFile(deliveriesFile, {}, log, "deliveries.json");
      if (all === null || typeof all !== "object" || Array.isArray(all)) return {};
      const now = Date.now();
      const kept = {};
      let pruned = 0;
      for (const [jobId, rec] of Object.entries(all)) {
        if (rec && Number.isFinite(rec.at) && now - rec.at <= DELIVERY_RECORD_KEEP_MS) kept[jobId] = rec;
        else pruned++;
      }
      if (pruned) saveJsonFile(deliveriesFile, kept); // 걷어낸 것은 파일에도 남긴다
      return kept;
    },
    saveDelivery(jobId, rec) {
      const all = loadJsonFile(deliveriesFile, {}, log, "deliveries.json");
      const obj = all !== null && typeof all === "object" && !Array.isArray(all) ? all : {};
      obj[String(jobId)] = rec;
      saveJsonFile(deliveriesFile, obj);
    },
    close() {},
  };
}

/** SQLite 저장: 검토 이력·감시 등록부·전달 기록을 내장 SQLite(state.db)에 담는다.
 *  DB 핸들은 작업마다 열고 닫는다 — 사이에 핸들을 쥐고 있지 않아야 윈도우 정리(rmSync)가 EPERM에 막히지 않는다. */
function makeSqliteStore(sqlite, { stateDir, log, mode }) {
  const dbFile = path.join(stateDir, STORE_DB_NAME);
  const reviewFile = path.join(stateDir, "review.json");
  const watchesFile = path.join(stateDir, "watches.json");
  const deliveriesFile = path.join(stateDir, "deliveries.json");

  /** DB를 열고 표를 만든 뒤 fn(db)을 실행하고 핸들을 닫는다. */
  function withDb(fn) {
    const db = new sqlite.DatabaseSync(dbFile);
    try {
      db.exec(SCHEMA);
      return fn(db);
    } finally {
      try { db.close(); } catch { /* 이미 닫힘 */ }
    }
  }

  /** 트랜잭션: 중간에 실패하면 롤백하고 예외를 다시 던진다. */
  function tx(db, fn) {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* 이미 롤백됨 */ }
      throw e;
    }
  }

  function count(db, table) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    return row?.n ?? 0;
  }

  /**
   * 기존 JSON 파일을 한 번만 SQLite로 옮긴다.
   * 표가 비어 있고 파일이 있을 때만 옮기고, 옮긴 파일은 .imported-*로 보존한다.
   * 옮긴 뒤에는 표가 차 있어서 다시 옮기지 않는다 (state.db를 지우면 시작부터 다시이다).
   */
  function importJsonOnce(db) {
    if (count(db, "review_history") === 0 && fs.existsSync(reviewFile)) {
      const entries = loadJsonFile(reviewFile, [], log, "review.json");
      if (Array.isArray(entries)) {
        tx(db, () => {
          const st = db.prepare("INSERT INTO review_history (entry) VALUES (?)");
          for (const e of entries.slice(-REVIEW_CAP)) st.run(JSON.stringify(e));
        });
      }
      try {
        fs.renameSync(reviewFile, `${reviewFile}.imported-${Date.now()}`);
        log?.info?.("review.json을 SQLite(state.db)로 옮기고 원본을 review.json.imported-*로 보존함");
      } catch (e) {
        log?.error?.("옮긴 뒤 review.json을 보존하지 못함 (데이터는 state.db에 있음)", e);
      }
    }
    if (count(db, "watches") === 0 && fs.existsSync(watchesFile)) {
      const obj = loadJsonFile(watchesFile, {}, log, "watches.json");
      if (obj !== null && typeof obj === "object" && !Array.isArray(obj)) {
        tx(db, () => {
          const st = db.prepare("INSERT INTO watches (key, entry) VALUES (?, ?)");
          for (const [k, v] of Object.entries(obj)) st.run(String(k), JSON.stringify(v));
        });
      }
      try {
        fs.renameSync(watchesFile, `${watchesFile}.imported-${Date.now()}`);
        log?.info?.("watches.json을 SQLite(state.db)로 옮기고 원본을 watches.json.imported-*로 보존함");
      } catch (e) {
        log?.error?.("옮긴 뒤 watches.json을 보존하지 못함 (데이터는 state.db에 있음)", e);
      }
    }
    if (count(db, "idempotency") === 0 && fs.existsSync(deliveriesFile)) {
      const obj = loadJsonFile(deliveriesFile, {}, log, "deliveries.json");
      if (obj !== null && typeof obj === "object" && !Array.isArray(obj)) {
        tx(db, () => {
          const st = db.prepare("INSERT INTO idempotency (job_id, entry) VALUES (?, ?)");
          for (const [k, v] of Object.entries(obj)) st.run(String(k), JSON.stringify(v));
        });
      }
      try {
        fs.renameSync(deliveriesFile, `${deliveriesFile}.imported-${Date.now()}`);
        log?.info?.("deliveries.json을 SQLite(state.db)로 옮기고 원본을 deliveries.json.imported-*로 보존함");
      } catch (e) {
        log?.error?.("옮긴 뒤 deliveries.json을 보존하지 못함 (데이터는 state.db에 있음)", e);
      }
    }
  }

  // 생성할 때 한 번 열어 본다: DB가 깨졌으면 여기서 바로 JSON 폴백으로 간다.
  try {
    withDb(() => {});
    // macOS·Linux에서는 나만 읽을 수 있게 권한을 좁힌다 (audit.key 관례)
    if (process.platform !== "win32") {
      try { fs.chmodSync(dbFile, 0o600); } catch { /* 일부 시스템은 허용하지 않음 */ }
    }
  } catch (e) {
    const why = `내장 SQLite를 쓸 수 없음 (${e?.code || e?.message || e})`;
    if (mode === "sqlite") log?.error?.(`${why} — JSON 저장으로 폴백함`);
    else log?.warn?.(`${why} — JSON 저장으로 폴백함`);
    return null;
  }

  return {
    kind: "sqlite",
    loadReview() {
      return withDb((db) => {
        importJsonOnce(db);
        const rows = db.prepare("SELECT entry FROM review_history ORDER BY seq").all();
        const out = [];
        for (const r of rows) {
          try {
            const e = JSON.parse(r.entry);
            if (e !== null && typeof e === "object") out.push(e);
          } catch { /* 깨진 줄은 무시 */ }
        }
        return out.slice(-REVIEW_CAP);
      });
    },
    saveReview(list) {
      const entries = (Array.isArray(list) ? list : []).slice(-REVIEW_CAP);
      withDb((db) => {
        importJsonOnce(db);
        tx(db, () => {
          db.exec("DELETE FROM review_history");
          const st = db.prepare("INSERT INTO review_history (entry) VALUES (?)");
          for (const e of entries) st.run(JSON.stringify(e));
        });
      });
    },
    loadWatches() {
      return withDb((db) => {
        importJsonOnce(db);
        const rows = db.prepare("SELECT key, entry FROM watches").all();
        const out = {};
        for (const r of rows) {
          try {
            const e = JSON.parse(r.entry);
            if (e !== null && typeof e === "object" && !Array.isArray(e)) out[r.key] = e;
          } catch { /* 깨진 줄은 무시 */ }
        }
        return out;
      });
    },
    saveWatches(obj) {
      const entries = obj !== null && typeof obj === "object" && !Array.isArray(obj) ? Object.entries(obj) : [];
      withDb((db) => {
        importJsonOnce(db);
        tx(db, () => {
          db.exec("DELETE FROM watches");
          const st = db.prepare("INSERT INTO watches (key, entry) VALUES (?, ?)");
          for (const [k, v] of entries) st.run(String(k), JSON.stringify(v));
        });
      });
    },
    loadDeliveries() {
      return withDb((db) => {
        importJsonOnce(db);
        const rows = db.prepare("SELECT job_id, entry FROM idempotency").all();
        const now = Date.now();
        const out = {};
        const stale = [];
        for (const r of rows) {
          try {
            const e = JSON.parse(r.entry);
            if (e && Number.isFinite(e.at) && now - e.at <= DELIVERY_RECORD_KEEP_MS) out[r.job_id] = e;
            else stale.push(r.job_id);
          } catch {
            stale.push(r.job_id); // 깨진 기록은 다시 쓰지 말고 걷어낸다
          }
        }
        if (stale.length) {
          tx(db, () => {
            const del = db.prepare("DELETE FROM idempotency WHERE job_id = ?");
            for (const k of stale) del.run(k);
          });
        }
        return out;
      });
    },
    saveDelivery(jobId, rec) {
      withDb((db) => {
        importJsonOnce(db);
        tx(db, () => {
          // 같은 작업 기록은 제자리에서 고친다 (UPSERT) — 다른 작업의 기록을 잃지 않는다
          db.prepare("INSERT INTO idempotency (job_id, entry) VALUES (?, ?) ON CONFLICT(job_id) DO UPDATE SET entry = excluded.entry")
            .run(String(jobId), JSON.stringify(rec));
        });
      });
    },
    close() { /* 핸들은 작업마다 이미 닫았다 — 할 일이 없다 */ },
  };
}

/**
 * 저장 계층을 연다.
 * backend "auto"(기본): 내장 SQLite(node:sqlite, Node 22.13+)가 있으면 state.db를 쓰고, 없으면 JSON 파일로 폴백한다.
 * backend "sqlite": SQLite를 요구하지만 쓸 수 없으면 이유를 로그에 남기고 JSON으로 폴백한다 (봇은 계속 뜬다).
 * backend "json": 무조건 JSON 파일 (폴백 경로를 시험할 때 쓴다).
 * SQLite 핸들은 작업마다 열고 닫는다 — 깨진 DB는 생성 시점에 잡아 JSON으로 폴백한다.
 * 학습(learning.json)은 이 계층 범위 밖이다 — bot.js가 기존대로 다룬다.
 */
export function createStore({ stateDir, log, backend = "auto" } = {}) {
  const dir = path.resolve(String(stateDir || "."));
  fs.mkdirSync(dir, { recursive: true });
  const mode = ["auto", "sqlite", "json"].includes(backend) ? backend : "auto";
  if (mode !== "json") {
    const sqlite = loadSqlite();
    if (sqlite) {
      const store = makeSqliteStore(sqlite, { stateDir: dir, log, mode });
      if (store) return store; // DB가 깨졌으면 null이 돌아와 아래 JSON으로 떨어진다
    } else if (mode === "sqlite") {
      log?.error?.("node:sqlite 모듈이 없음 (Node 22.13 이상 필요) — JSON 저장으로 폴백함");
    }
  }
  return makeJsonStore({ stateDir: dir, log });
}