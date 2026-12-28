/**
 * 오토타 가드: 보안 신호를 받아 기준표대로 강하게 좁힌다 (디스코드 없이 시험할 수 있게 분리).
 *
 * 단계별 조치 (기준 ② — 강도에 비례해서):
 *   L1 기록  단독 신호            audit.log 기록 + !보안 경고만 (능동 조치 없음)
 *   L2 경고  신호 반복·중대 신호   오너에게 즉시 디스코드 알림 + !lock 권장 안내
 *   L3 좁힘  복수 신호 결합        위험 승인에 코드 강제, 예약 제한 등 설정 자동 좁힘
 *   L4 잠금  고신뢰 사건           자동 !lock + 오너 알림 — 명령·작업·예약 정지, 코드만 해제
 *
 * 규칙:
 *   - 자동은 조임만(상향 결합): 여러 신호가 겹치면 가장 높은 조치만 취한다.
 *   - 하향은 사람만: 가드는 자기 조치를 스스로 풀지 않는다 (재시작하면 런타임 상태는 새로 시작).
 *   - L3(좁힘)은 코드 잠금(TOTP)과 무관하게 항상, L4/동결 영속은 TOTP가 켜진 경우만.
 *   - TOTP가 꺼져 있는데 L4까지 왔으면 자동 잠금 대신 동결(메모리) + 알림: 잠그면 오너도 못 풀기 때문.
 *     동결은 재시작하면 풀리고 lock.json을 쓰지 않는다.
 *   - AUTOGUARD=false면 자동 조치(L2~L4) 없이 기록(L1)만 남긴다.
 *   - 실패 대응 ⑥: 조치마다 3회 재시도, 최종 실패는 좁은 쪽 기본(조임 플래그는 항상 먼저 켠다),
 *     알림 실패는 호출자가 콘솔+audit.log로 받침, 반복 실패는 한 단계 승격(actionFailure 기록).
 *   - ⑥ 한계 도달: 잠금·동결 조치가 3번 다 실패하면 actions.onLimit → 자동 비상 정지(EP)로 넘어간다.
 */

export const LEVEL = { L1: 1, L2: 2, L3: 3, L4: 4 };

/** 신호 종류. 표기는 !보안 보고와 알림에 쓴다. */
export const SIGNAL_KINDS = {
  stranger: "낯선 사람",
  unlockFail: "코드 실패",
  lockedRequest: "잠긴 상태 요청",
  approvalFail: "승인 실패",
  lockFileBroken: "잠금 파일 깨짐",
  auditTampered: "감사 변조",
  restartPersist: "재시작 위험 지속",
  actionFailure: "조치 실패",
};

/** 기준표 ②의 문턱값. 바꾸면 문서·시험과 함께 고친다. */
export const THRESHOLDS = {
  windowMs: 24 * 3600_000, // 신호를 세는 시간 범위 (하루)
  repeatAt: 2, // 같은 신호 2회 이상 → L2 (신호 반복)
  chainAt: 3, // 코드 실패 연쇄 3회 → L3
  severeAt: 5, // 코드 실패 연쇄 5회(게이트 시도 제한과 동시) → L4
  combineAt: 2, // 서로 다른 신호 종류가 L2 이상 2종 이상 → L3 (복수 신호 결합)
};

const RETRIES = 3; // ⑥ 실패 대응: 조치마다 세 번까지

/** 신호가 몇 회 나왔는지에 따른 그 신호 자체의 단계. */
export function levelOf(kind, n, detail = {}) {
  switch (kind) {
    case "auditTampered":
      return LEVEL.L4; // 고신뢰 사건: 감사 변조는 L4 직행
    case "lockFileBroken":
      return LEVEL.L2; // 잠긴 것으로 간주(배치 1 fail-safe) + 오너 알림
    case "restartPersist": {
      const streak = Number(detail.streak) || 0;
      if (streak >= 4) return LEVEL.L4;
      if (streak === 3) return LEVEL.L3;
      if (streak === 2) return LEVEL.L2;
      return LEVEL.L1;
    }
    case "unlockFail":
      if (n >= THRESHOLDS.severeAt) return LEVEL.L4;
      if (n >= THRESHOLDS.chainAt) return LEVEL.L3;
      if (n >= THRESHOLDS.repeatAt) return LEVEL.L2;
      return LEVEL.L1;
    default:
      // 낯선 사람·잠긴 상태 요청·승인 실패: 반복되면 L2, 그 이상은 못 감 (낯선 사람은 알림만)
      return n >= THRESHOLDS.repeatAt ? LEVEL.L2 : LEVEL.L1;
  }
}

export class AutoGuard {
  /**
   * enabled: AUTOGUARD 스위치. totpEnabled: 코드 잠금이 켜져 있는지.
   * actions = { notify(text), narrow(), lock(by), freeze(reason) } — 호출 가능한 함수(비동기여도 됨).
   *  - narrow/lock/freeze는 조임 플래그를 먼저 세운 뒤 호출한다 (실패해도 좁은 쪽 기본).
   *  - notify 실패는 3회 재시도하고, 최종 실패는 한 단계 승격으로 기록한다 (무한 루프 없음).
   */
  constructor({ enabled = true, totpEnabled = false, now = () => Date.now(), actions = {} } = {}) {
    this.enabled = enabled;
    this.totpEnabled = Boolean(totpEnabled);
    this.now = now;
    this.actions = { notify: null, narrow: null, lock: null, freeze: null, onLimit: null, ...actions };
    this.times = new Map(); // 신호 종류 → [시각] (창 안것만 유효)
    this.applied = 0; // 지금까지 취한 최고 단계 (상향 결합 — 스스로 내려가지 않음)
    this.narrowed = false; // L3 런타임 좁힘 적용 여부 (재시작하면 거짓)
    this.frozen = false; // 동결 여부 (재시작하면 거짓)
    this.locked = false; // L4 자동 잠금 적용 여부
    this.notified = new Set(); // 이미 알림을 보낸 키 (같은 키는 다시 보내지 않음)
    this.log = []; // 최근 신호 기록 (!보안 보고·사건 리포트에 씀)
  }

  /** 창 안에서의 이 신호 횟수 (기록만 하고 부수 효과 없음). */
  count(kind) {
    const t = this.now();
    const kept = (this.times.get(kind) || []).filter((x) => t - x <= THRESHOLDS.windowMs);
    this.times.set(kind, kept);
    return kept.length;
  }

  /** 지금 L2 이상인 신호 종류의 수 (복수 신호 결합 판단용). 실제로 나온 신호만 센다 (count 0인 종류는 결합에 넣지 않는다). */
  hotKinds() {
    const hot = new Set();
    for (const kind of Object.keys(SIGNAL_KINDS)) {
      if (kind === "actionFailure") continue;
      const n = this.count(kind);
      if (n === 0) continue;
      if (levelOf(kind, n, this.detailOf(kind)) >= LEVEL.L2) hot.add(kind);
    }
    return hot;
  }

  detailOf(kind) {
    for (let i = this.log.length - 1; i >= 0; i--) if (this.log[i].kind === kind) return this.log[i].detail;
    return {};
  }

  /**
   * 신호 하나를 받는다. L1 기록 → 단계 계산 → 상향 결합 → 조치 실행.
   * 돌려주는 값: { kind, n, level, applied, why, actions: [{ name, ok, error? }] }
   */
  async observe(kind, detail = {}) {
    if (!SIGNAL_KINDS[kind]) throw new Error(`알 수 없는 오토타 가드 신호: ${kind}`);
    const t = this.now();
    const arr = this.times.get(kind) || [];
    arr.push(t);
    this.times.set(kind, arr);
    const n = arr.filter((x) => t - x <= THRESHOLDS.windowMs).length;
    this.log.push({ kind, at: t, detail, n });
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);

    const record = { kind, n, applied: false, actions: [] };
    if (!this.enabled) {
      record.level = LEVEL.L1;
      record.why = "AUTOGUARD 꺼짐 — 기록만 (L1)";
      return record;
    }

    // 단계 계산
    let level = levelOf(kind, n, detail);
    let why = `${SIGNAL_KINDS[kind]} ${n}회`;
    if (kind === "actionFailure") {
      // ⑥ 반복 실패 = 신호 승격: 지금 단계에서 한 단계 높인다 (최후는 사람: !긴급 종료·네트워크 차단)
      level = Math.min(this.applied + 1, LEVEL.L4);
      why = `조치 실패 ${n}회 — 조치 승격`;
    }
    // 상향 결합: 서로 다른 신호가 L2 이상 combineAt종 이상이면 L3 (L4인 신호는 그대로)
    if (level >= LEVEL.L2 && level < LEVEL.L4) {
      const hot = this.hotKinds();
      if (hot.size >= THRESHOLDS.combineAt) {
        level = LEVEL.L3;
        why = `복수 신호 결합(${[...hot].map((k) => SIGNAL_KINDS[k]).join("·")}) — ${why}`;
      }
    }
    record.level = Math.max(this.applied, level);
    record.why = why;

    // L2 이상 경고 알림 (소스·단계당 한 번)
    if (level >= LEVEL.L2) {
      await this.notify(`l${level}:${kind}`, this.alertText(level, why));
    }
    // L3 좁힘 (한 번만 — 플래그가 막는다)
    if (record.level >= LEVEL.L3 && !this.narrowed) {
      this.narrowed = true;
      record.applied = true;
      record.actions.push(await this.run("narrow", () => this.actions.narrow?.()));
    }
    // L4: TOTP 켜짐 → 자동 잠금, 꺼짐 → 동결 + 알림
    if (record.level >= LEVEL.L4 && !this.locked && !this.frozen) {
      record.applied = true;
      if (this.totpEnabled) {
        this.locked = true;
        record.actions.push(await this.run("lock", () => this.actions.lock?.("autoguard")));
        await this.notify(`l4:${kind}`, this.alertText(LEVEL.L4, why));
      } else {
        this.frozen = true;
        record.actions.push(await this.run("freeze", () => this.actions.freeze?.(why)));
        await this.notify(`l4:${kind}`, this.alertText(LEVEL.L4, why));
      }
    }
    this.applied = Math.max(this.applied, record.level);
    return record;
  }

  alertText(level, why) {
    const lockHint = this.totpEnabled
      ? "본인이 한 일이 아니라면 지금 `!잠금`으로 잠그세요."
      : "코드 잠금이 꺼져 있어 잠금 해제 코드로 풀 수 있는 잠금이 막혀 있어요 — PC에서 설정을 확인하세요.";
    if (level === LEVEL.L2) return `🚨 [오토타 가드] 보안 신호가 반복·중대합니다: ${why}. ${lockHint} 기록은 \`audit.log\`·\`!보안\`에 있어요.`;
    if (level === LEVEL.L3)
      return `🔶 [오토타 가드] 설정을 좁혔어요(L3): ${why} — 위험 승인에 코드 강제를 켜고 예약 작업을 제한했어요. 재시작하면 풀려요. ${lockHint}`;
    return `🔒 [오토타 가드] 고신뢰 사건 대응(L4): ${why} — 명령·작업·예약을 멈췄어요. ${
      this.totpEnabled ? "`!잠금해제 코드`로만 해제할 수 있어요." : "동결 상태예요(재시작하면 풀림). PC에서 관리 메뉴로 멈춘 뒤 설정을 고치고(TOTP 켜기 등) 다시 켜세요."
    } ${lockHint}`;
  }

  async notify(key, text) {
    if (this.notified.has(key)) return { name: "notify", ok: true, skipped: true };
    this.notified.add(key);
    return this.run("notify", () => this.actions.notify?.(text));
  }

  /** ⑥: 조치마다 세 번까지. 최종 실패는 좁은 쪽 기본(플래그는 이미 켜짐) + 승격 기록. */
  async run(name, fn) {
    let last = null;
    for (let i = 1; i <= RETRIES; i++) {
      try {
        await fn?.();
        return { name, ok: true };
      } catch (e) {
        last = e;
      }
    }
    const message = String(last?.message || last);
    // 반복 실패 = 신호 승격: 실패할 때마다 한 단계 높이고 기록한다 (최후의 최후는 사람: !긴급 종료·네트워크 차단).
    this.applied = Math.min(this.applied + 1, LEVEL.L4);
    this.log.push({ kind: "actionFailure", at: this.now(), detail: { label: name, error: message }, n: 1 });
    // ⑥ 한계 도달: 조임 조치(잠금·동결)가 세 번 다 실패하면 자동 비상 정지(EP)로 넘어간다 — 조치를 못 취했으므로 동결+보존+알림으로 최후 대응.
    // EP 자체의 실패는 EP가 기록한다 (여기서 던지지 않는다 — 무한 루프 방지).
    if ((name === "lock" || name === "freeze") && this.actions.onLimit) {
      try {
        await this.actions.onLimit(name, message);
        return { name, ok: false, error: new Error(message), emergency: true };
      } catch {
        return { name, ok: false, error: new Error(message), emergencyFailed: true };
      }
    }
    return { name, ok: false, error: new Error(message) };
  }

  /** !보안 보고에 붙일 요약. 신호가 없으면 signals는 빈 배열. */
  summary() {
    const signals = [];
    for (const kind of Object.keys(SIGNAL_KINDS)) {
      const n = this.count(kind);
      if (n > 0) signals.push(`${SIGNAL_KINDS[kind]} ${n}회`);
    }
    return {
      enabled: this.enabled,
      totpEnabled: this.totpEnabled,
      applied: this.applied,
      narrowed: this.narrowed,
      frozen: this.frozen,
      locked: this.locked,
      signals,
      recent: this.log.slice(-10).map((r) => `${SIGNAL_KINDS[r.kind]}×${r.n}`),
    };
  }
}