# 3D 모델링 기초 (3D Modeling Basics)

3D 모델링은 3차원 공간에서 물체의 형상을 숫자 표현으로 만드는 일이다. 3D 프린팅·게임·영화·CAD·AR/VR의 전 단계이며, 어떤 공정을 쓰든 모델 품질이 결과를 좌우한다.

## 주요 모델링 방식

- **폴리곤 모델링(polygon / mesh)**: 정점(vertex)·edge·폴리곤(면)으로 형상을 표현. 게임·애니메이션·렌더링 표준. tri, quad, n-gon.
- **NURBS / 곡면**: 수식으로 매끄러운 곡면을 표현. 자동차·항공·산업 디자인(CAD)의 표면 품질에 유리.
- **파라메트릭 / 프로그래밍 모델링**: 코드·파라미터로 형상 생성(OpenSCAD, Blender Python, CadQuery). 반복·변형에 강함.
- **스컬팅(sculpting)**: 점토처럼 밀어다듬는 방식(ZBrush, Blender sculpt mode). 유기적 형상·캐릭터에 적합.
- **포토그래메트리 / 스캔**: 실제 물건을 사진·레이저로 스캔해 mesh로 만듦.

## 범용 도구

- **Blender**: 무료·오픈소스. 모델링·스컬팅·렌더링(Cycles/Eevee)·애니메이션·영상 편집까지 통합. 가장 널리 쓰이는 취미·인디 도구.
- **Fusion 360 / Onshape**: 클라우드 CAD, 무료 개인 버전 있음. 기계 부품·3D 프린팅에 적합. 파라메트릭 방식.
- **FreeCAD**: 오픈소스 파라메트릭 CAD.
- **SolidWorks / NX / Creo**: 산업 표준 기계 CAD(유료).
- **ZBrush / Nomad Sculpt**: 디지털 스컬팅 특화.
- **Tinkercad**: 초보자·교육용 브라우저 CAD.

## 3D 프린팅용 모델링(mesh 품질) 요점

프린팅용 모델은 **manifold(매니폴드)**여야 한다. 모든 edge가 정확히 두 face에 공유돼 폐쇄된 solid라는 뜻이다. non-manifold·구멍·뒤집힌 normal은 slicer 오류를 만든다.

- **watertight(밀폐)**: 구멍 없이 닫힌 표면. 구멍 메우기(hole filling).
- **normal 방향 일관**: 바깥쪽을 가리키게 recalculate·flip.
- **self-intersection 제거**: 서로 겹치는 face가 없게.
- **thickness 확인**: wall이 최소 두께 이상(프린팅 DFM 참고).
- **scale(크기) 확인**: mm 단위인지, 실제 치수인지. slicer의 임의 scale에 주의.
- **repair 도구**: Blender 3D-Print Toolbox, Meshmixer(무료), netfabb, Microsoft 3D Builder.

## 파일 형식

- **STL**: 가장 보편적. 삼각형 mesh만, 색상·재질 없음. 이진(binary)과 ascii 존재.
- **3MF**: 최신 표준. 색상·재질·여러 object·단위를 포함, printer-friendly. STL을 대체하는 추세.
- **OBJ**: mesh + UV·재질·색상. 게임·렌더링에 많음.
- **STEP / IGES**: CAD exact 형식(곡면·파라메트릭 유지). 기계 부품 교환의 표준.
- **FBX / glTF**: 게임·real-time 렌더링용, 애니메이션 포함.
- **PLY**: point cloud·스캔 결과에 많이 씀.

## 핵심 개념

- **토폴로지(topology)**: mesh의 연결 구조. quad가 더 좋음(서브디비전·변형에 유리), tri는 호환성 좋음.
- **subdivision surface**: low-poly를 매끄럽게 세분화(catmull-clark).
- **UV mapping**: 2D texture를 3D 표면에 입히는 전개.
- **rigging / skinning**: bone에 mesh를 묶어 animation 가능하게.
- **booleans(union/subtract/intersect)**: 형식 합성. manifold이 깨지기 쉬워 신중히.
- **modifiers**: Blender의 mirror, array, solidify, bevel, boolean 등 비파괴 변경.

## 측정·검증

- 치수 확인: CAD는 exact, mesh는 bounding box·측정 도구로.
- 간섭 검사(clash detection): 움직이는 부품의 간섭 확인.
- 질량 특성(mass properties): 부피·면적·질량(재질 밀도를 입력하면 계산).