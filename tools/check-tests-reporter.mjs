// node --test의 사용자 정의 보고기. 결과표(tools/check-tests.mjs)를 만드는 데 필요한 사건만 한 줄에 하나씩 JSON으로 적는다.
// 쓰는 법: node --test --test-reporter=<이 파일의 file:// 주소> --test-reporter-destination=<받아 적을 파일>
const line = (obj) => `${JSON.stringify(obj)}\n`;

export default async function* checkTestsReporter(source) {
  for await (const { type, data = {} } of source) {
    if (type === "test:start") {
      yield line({ e: "start", file: data.file, name: data.name, nesting: data.nesting });
    } else if (type === "test:pass" || type === "test:fail") {
      yield line({
        e: type === "test:pass" ? "pass" : "fail",
        file: data.file,
        name: data.name,
        nesting: data.nesting,
        skip: data.skip, // 건너뛴 사유(글자). 사유 없이 건너뛰면 true
        todo: data.todo,
        expectFailure: data.expectFailure, // '실패 예상' 표시가 붙은 시험 (실패해도 통과로 보고된다)
        kind: data.details?.type, // "test" 또는 "suite"
        failure: data.details?.error?.failureType,
      });
    } else if (type === "test:diagnostic" && !data.nesting) {
      yield line({ e: "diag", message: String(data.message ?? "") }); // 끝에 나오는 합계 줄(tests 200 등)이 여기로 온다
    }
  }
}
