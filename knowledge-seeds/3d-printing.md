# 3D 프린팅 기초 (3D Printing Basics)

3D 프린팅은 3차원 모델링 파일을 층(layer)으로 쌓아 실제 물체로 만드는 **적층 제조(additive manufacturing)** 기술이다. 삭제를 이용하는 밀링·선반(subtractive)과 달리 재료를 쌓아올려 제작한다.

## 주요 공정 방식

- **FDM / FFF (Fused Deposition Modeling, 용융 적층)**: 녹인 열가소성 필라멘트를 노즐로 층층이 압출. 가장 보편적이고 저가. 대표 소재 PLA, ABS, PETG, TPU.
- **SLA (Stereolithography, 광경화)**: 자외선 레이저로 액상 레진(resin)을 층마다 경화. 정밀·매끄러운 표면. 치아·보석·미니어처에 많음.
- **DLP (Digital Light Processing)**: SLA와 비슷하나 프로젝터로 한 층 통째로 경화. 빠름.
- **SLS (Selective Laser Sintering, 선택적 레이저 소결)**: 레이저로 분말(나일론 PA12 등)을 소결. 서포트 없이 복잡한 형상 가능.
- **SLM / DMLS (금속 레이저 용융)**: 금속 분말을 레이저로 용융. 금속 부품을 실제로 제작하는 데 사용.
- **PolyJet / MultiJet**: 여러 재료를 동시 분출해 경도·색·투명도 조합 가능.

## FDM 핵심 설정

- **layer height(층 두께)**: 0.1~0.3mm. 작을수록 정밀하고 매끄럽지만 인쇄 시간이 길어짐.
- **infill(내부 채움 밀도)**: 내부 격자 채움량(%). 강도 보강용. 보통 10~30%, 강하게 하려면 50%+.
- **nozzle(노즐) 직경**: 표준 0.4mm. 0.2(세밀)~0.8(빠름·대형).
- **print speed, first layer speed**: 첫 층은 접착 위해 느리게.
- **bed adhesion(접착)**: PEI sheet, glue stick, masking tape. 첫 층이 뜨면 bed adhesion 실패로 전체 실패.

## 흔한 결함과 원인

- **warping(뒤틀림)**: 냉각 수축으로 모서리 뜸. ABS는 히티드 베드+엔클로저 필요, PLA는 bed 50~60℃.
- **stringing / oozing(실 날림)**: 이동 중 용융 재료가 새어 나옴. retraction 거리·속도 조정.
- **layer shifting(층 어긋남)**: 벨트 느슨림, 기계 공진, 과속 인쇄.
- **elephant foot(코끼리 발)**: 첫 층 압력으로 밑동이 벌어짐. first layer horizontal expansion 조정.
- **under-extrusion(부족 압출)**: nozzle 막힘, filament 걸림, 온도 낮음, flow율 낮음.

## 소재별 특성

- **PLA**: 생분해(옥수수 전분 계열), 취급 쉬움, 저온(190~220℃), bed 50~60℃. 내열 낮음(약 60℃). 취미·prototyping 표준.
- **ABS**: 내열·내충격, 고온(230~250℃)+히티드 베드(100℃). 아세톤 smoothing 가능. smoke·수축이 큼.
- **PETG**: PLA의 쉬움 + ABS의 내열·내충격. food-safe 후보이나 food contact 인증은 별도 확인.
- **TPU / TPE**: 유연고무(flexible). shock absorber, phone case, gasket. 직접 구동 extruder 필요.
- **Nylon (PA)**: 내마모·인성. SLS 또는 흡습 관리된 FDM. 건조 보관이 중요(hygroscopic).
- **Carbon/Glass fiber reinforcement**: 강성·내열 상승, nozzle 마모가 큼(경화 노즐 필요).

## 후처리(post-processing)

- support 제거, layer line sanding(0~4000 grit), acetone vapor smoothing(ABS), annealing(내열 향상), dyeing, epoxy coating.
- 치수 정밀도는 보통 ±0.1~0.5% 또는 ±0.1~0.5mm. 고정밀 요구면 보정(offset) 또는 machining 조합.

## 설계(DFM, Design for Manufacturability) 요점

- 최소 wall 두께는 nozzle 직경의 약 두 배(0.4mm nozzle → 0.8mm 이상).
- overhang는 45° 이하 권장(그 이상은 support 필요). bridging은 짧게.
- 큰 평면은 약간 dome하거나 rib를 넣어 warping 방지.
- 움직이는 부분은 clearance 0.2~0.4mm 확보(FDM 기준).