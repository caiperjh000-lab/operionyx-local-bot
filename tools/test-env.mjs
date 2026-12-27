// 시험 전용: 운영 설정(.env)이 시험에 새는 것을 막는다.
// bot.js를 불러오면 지금 폴더의 .env를 읽는데, 아직 정하지 않은 환경변수는 .env 값으로 채운다.
// 사용자 .env에 AGENT_BACKEND=local·LOCAL_MEMORY_DIR·TOTP_SECRET·GUEST_CHAT 등이 들어 있으면
// 시험에 새서: 가짜 Claude 대신 실제 모델 서버를 부르고, 진짜 기억 폴더(G:\ai\memory 등)를 건드리고,
// 잠금이 켜져 요청이 거부되고, 시작 검증에서 봇이 죽는다.
// bot.js를 불러오는 시험 파일은 불러기 전에 testEnv()를 호출한다.
// 시험 파일이 이미 정한 값은 덮어쓰지 않는다(빠진 것만 채운다).
// 값은 .env가 없는 CI에서 시험을 돌릴 때의 기본값과 같다.
export function testEnv(pins = {}) {
  const defaults = {
    AGENT_BACKEND: "claude", // local이 새면 가짜 Claude를 우회해 실제 서버를 부르고, GUEST_CHAT 검증에 걸린다
    GUEST_CHAT: "false", // on이 새면 claude 백엔드에서 시작 검증이 실패한다 (기본은 꺼짐)
    LOCAL_MEMORY_DIR: "", // 실제 기억 폴더가 새면 시험이 진짜 기억을 읽거나 지운다 → CLAUDE_CONFIG_DIR 기반 짐작으로 되돌린다
    TOTP_SECRET: "", // 잠금이 켜져 요청이 거부된다 (기본은 꺼짐)
  };
  for (const [k, v] of Object.entries({ ...defaults, ...pins })) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
