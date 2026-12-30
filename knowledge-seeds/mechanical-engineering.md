# 기계 공학 기초 (Mechanical Engineering Basics)

기계 공학은 동력·운동·재료를 이해하고 부품과 장치를 설계·제작·제어하는 학문이다. 정역학·동역학, 역학(유체·열·재료), 제어, 제조가 핵심 축이다.

## 정역학 / 동역학 (statics / dynamics)

- **정역학(statics)**: 알짜힘·알짜모멘트가 0인 평형. free body diagram(FBD, 자유물체도)이 기본 도구.
- **동역학(dynamics)**: 뉴턴 제2법칙 F = m·a. 운동량·일·에너지 보존.
- **모멘트(moment / torque)**: M = F × d(레버 팔). 지레·볼트 조임·회전 계산에 필수.
- **관성모멘트(moment of inertia)**: 회전 운동의 저항. I = Σ m·r². 회전 가속도 τ = I·α.
- **마찰(friction)**: 정마찰(한계 μs·N), 동마찰(μk·N). 나사·벨트·브레이크 설계에 직결.

## 재료 역학 (strength of materials)

- **응력(stress) σ = F/A**: 단위 면적당 힘. 인장·압축·전단·휨.
- **변형률(strain) ε = ΔL/L**: 단위 길이당 변형. 응력-변형률 곡선에서 항복점(yield point)이 설계 한계.
- **항복 강도 vs 파단 강도**: 설계는 보통 항복 기준으로 safety factor를 둔다.
- **safety factor (SF)**: SF = 재료 강도 / 작업 응력. 일반 구조는 1.5~3, 동적·안전 관련은 더 높게.
- **휨(bending)**: 보의 처짐 δ = FL³/(48EI)(중앙 하중 단순지지). I(단면 2차모멘트)가 강성을 좌우.
- **피로(fatigue)**: 반복 하중에 의한 파단. 정적 하중보다 낮은 응력에서도 발생.
- **열처리**: 담금질(quenching)·강화·인화(tempering)로 강도·경도 조정.

## 동력 전달 (power transmission)

- **기어(gear)**: 모듈러(module)·이빨 수로 비율. 감속비 = driven/driver. 백래시 방지 위해 helical·worm 기어 사용.
- **벨트·체인(belt/chain)**: 중심 거리 멀 때 사용. 벨트는 충격 흡수·소음 감소, 체인은 미끄럼 없음.
- **축(shaft)·커플링(coupling)·베어링(bearing)**: 회전 축을 지지. 베어링은 마찰을 줄이고 축을 정렬.
- **스크루·리드 스크루(screw / lead screw)**: 회전 → 직선 운동. 3D 프린터 Z축, CNC에 사용.
- **동력·토크·속도 관계**: P = τ·ω (ω는 각속도). 감속비가 높으면 토크는 커지고 속도는 낮아진다.

## 유체·열 (fluids / thermodynamics)

- **유체 정역학**: Pascal의 원리(유압), Bernoulli(유속·압력 관계).
- **유체 동역학**: 점성·난류(Reynolds number), 관로 손실.
- **열전달**: 전도(conduction)·대류(convection)·복사(radiation). 열교환기 설계의 기반.
- **열역학 제1·2법칙**: 에너지 보존, 엔트로피(효율 한계). Carnot efficiency.

## 제조 (manufacturing)

- **삭제식(subtractive)**: 선반(lathe)·밀링(milling)·연마(grinding)·EDM. 정밀하지만 재료를 제거해 폐기가 큼.
- **성형(forming)**: 단조(forging)·압연(rolling)· 프레스 성형(stamping)·사출금형. 대량 생산에 적합.
- **적층(additive)**: 3D 프린팅(자세한 내용은 '3D 프린팅 기초' 참고). 복잡한 형상·시제품 제작에 유리.
- **결합(joining)**: 용접(welding)·브레이징(brazing)·납땜(soldering)·볼트·리벳·접착.
- **공차·맞물림(tolerance / fit)**: 치수 공차와 맞물림(clearance/interference/transition fit). ISO 공차 시스템(H7/g6 등).

## 제어·메카트로닉스 (control / mechatronics)

- **피드백 제어(feedback control)**: 센서로 측정 → 오차 → 액추에이터로 보정. PID control(비율·적분·미분)이 표준.
- **센서(sensor)**: 엔코더(회전 위치)·로드셀(힘)·열전대(온도)·IMU(가속도·자세).
- **액추에이터(actuator)**: 모터(서보·스텝퍼)·솔레노이드·공기압실린더(pneumatic cylinder).
- **기계 설계 절차**: 요구 사항 정의 → 개념 설계 → 세부 설계 → 시뮬레이션(FEA/CFD) → 시제품(prototype) → 시험·검증.

## 설계 도구

- **CAD**: Fusion 360, SolidWorks, FreeCAD, Onshape (자세한 내용은 '3D 모델링 기초' 참고).
- **CAE/시뮬레이션**: FEA(유한요소, 응력·열), CFD(유체), Multibody dynamics(기구 운동).
- **FEA 기본**: 형상을 요소로 나눠 응력·변형을 해석. 경계 조건·하중·재질 정의가 결과를 좌우하며, mesh 품질(세분화)이 정확도에 영향.

## 엔지니어링 실무 요점

- 단위 일관성(SI: m, kg, s, N, Pa)이 계산 오류의 대부분을 막는다.
- 표준 부품(볼트·베어링·기어)는 카탈로그 기준으로 선정한다.
- 조립·분해(assembly / disassembly) 가능성을 설계 단계에서 고려한다.
- 안전(safety): 방벽·인터록·긴급정지는 규제와 기준이 요구한다.