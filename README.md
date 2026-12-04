# Library Tracker (Figma plugin)

현재 파일에서 **어떤 레이어가 어떤 라이브러리의 변수 컬렉션을 참조하고 있는지** 추적하고, 필요하면 다른 라이브러리 컬렉션의 변수로 스왑하는 플러그인입니다.
페이지의 Appearance(변수 모드) 메뉴에 남아 있는데 화면에서는 보이지 않는 컬렉션 — 숨김 레이어, 인스턴스 내부 레이어, 명시적 모드 지정, 스타일 내부 바인딩 등 — 의 "붙잡고 있는 노드"를 찾는 데 씁니다.

## 설치 & 빌드

```bash
npm install
npm run build      # dist/code.js, dist/ui.html 생성
npm run watch      # 개발 중 자동 재빌드
npm run typecheck
npm test           # 가짜 figma 환경에서 스캔/해석/정렬/스왑 검증
```

> 셸에서 `node`/`npm`을 못 찾으면 Homebrew 경로를 PATH에 추가하세요: `export PATH=/opt/homebrew/bin:$PATH`

## Figma 데스크톱에 로드하기

1. 위 명령으로 먼저 빌드합니다 (`dist/`가 있어야 함).
2. Figma **데스크톱 앱**에서 아무 디자인 파일을 엽니다.
3. 메뉴 **Plugins → Development → Import plugin from manifest…**
4. 이 폴더의 `manifest.json`을 선택합니다.
5. 이후 **Plugins → Development → Library Tracker**로 실행합니다.

코드를 고친 뒤에는 다시 빌드하고 플러그인을 재실행하면 됩니다 (`npm run watch` 사용 시 재실행만).
콘솔 로그는 **Plugins → Development → Show/Hide console**에서 볼 수 있습니다.

## 사용법

1. 범위 선택: **현재 페이지 / 전체 페이지 / 선택 영역**
2. **스캔** → 진행률 표시 후 결과 트리 표시
3. 트리: `라이브러리 → 컬렉션 (참조 노드 수) → 노드`
   - 노드 행: 레이어 이름, `페이지 › 부모 경로`, 참조 종류 배지, `숨김`(본인 또는 조상이 visible=false), `인스턴스 내부`
   - 하단 회색 줄: 정확한 바인딩 위치 (예: `fills[0].color → bg/primary`, `explicit mode: Dark`)
   - 행 클릭 → 해당 페이지로 이동, 노드 선택, 화면 맞춤
4. 필터: **숨김 노드만**, 컬렉션별 체크박스
5. 컬렉션 행의 **재스캔** — 그 컬렉션에 나열된 노드만 다시 읽어서 참조가 남았는지 확인합니다 (Figma에서 직접 고친 뒤 빠르게 확인할 때). 전체를 다시 훑지 않으므로 새로 생긴 참조는 찾지 못합니다 — 그때는 **스캔**을 쓰세요
6. **JSON 복사 / CSV 복사** — 현재 필터가 적용된 결과를 복사합니다

### 노드 정렬 (컬렉션 안)

"화면에 안 보이는데 컬렉션을 붙잡고 있는 원인"이 위에 오도록 그룹별로 정렬하고, 그룹이 바뀌는 지점에 구분 헤더를 넣습니다 (`src/ranking.ts`).

1. 페이지 모드 지정 — 페이지 노드의 explicit mode
2. 모드 지정 — 일반 노드의 explicit mode
3. 숨김 — 그 자리에서 지우거나 고칠 수 있음
4. 숨김(인스턴스 내부) — 원본 컴포넌트에서 고쳐야 함
5. 보임
6. 보임(인스턴스 내부)

같은 그룹 안에서는 직접 참조가 간접 alias보다 위에 오고, 나머지는 페이지 → 레이어 패널 순서를 유지합니다.

### 라이브러리 구분

| 표시 | 의미 |
|---|---|
| 라이브러리 이름 | `teamLibrary`의 활성 라이브러리 컬렉션 key와 매칭됨 |
| `Unknown library (remote)` | 원격 컬렉션이지만 현재 활성 라이브러리 목록에 없음 — 비활성화되었거나 **구버전 라이브러리**일 가능성 높음 |
| `Local (this file)` | 이 파일의 로컬 컬렉션 |
| `Unresolved` | 변수/컬렉션 ID를 해석하지 못함 (삭제된 변수 등) |

### 참조 종류

| 종류 | 출처 |
|---|---|
| `property` | `node.boundVariables`의 단일 필드 (width, itemSpacing, cornerRadius, opacity, characters…) |
| `fills` / `strokes` / `effects` / `layoutGrids` | 각 Paint/Effect/Grid 항목의 `boundVariables` (그라디언트 stop 포함) |
| `componentProperty` | 컴포넌트 속성에 바인딩된 변수 |
| `text segment` | `getStyledTextSegments`로 찾은 텍스트 부분 구간 바인딩 |
| `explicit mode` | `explicitVariableModes` — 노드(페이지 포함)에 모드를 직접 지정 |
| `style` | 노드가 쓰는 paint/text/effect/grid 스타일 안에 바인딩된 변수 |
| `indirect alias` | 참조한 변수의 값이 **다른 컬렉션**의 변수를 alias (1단계) |

## 변수 스왑

스캔 결과에서 한 컬렉션(예: 구버전 `[VOL][DS5] UI Library_v1.05 / UI theme`)을 참조하는 **변수 바인딩**을 다른 라이브러리 컬렉션의 변수로 갈아 끼웁니다. 컴포넌트·스타일은 Figma 기본 Swap library로 처리하세요.

1. 컬렉션 행의 **스왑** 버튼 → 스왑 패널
2. **대상**: 이 파일의 로컬 컬렉션(`Local (this file)`, 맨 위) 또는 활성화된 라이브러리 컬렉션 중 선택. 라이브러리가 없으면 Assets 패널에서 먼저 활성화. 로컬 대상은 import 없이 변수를 바로 바인딩하고 모드도 바로 읽습니다
   - **⛓ 바인딩 해제 (현재 값 유지)**를 고르면 아래 [바인딩 해제](#바인딩-해제)로 동작합니다
3. **변수 매핑**: 소스 컬렉션에서 실제로 쓰이는 변수만 표시
   - 이름 경로가 완전히 같고 `resolvedType`이 같으면 자동 매칭
   - 매칭 안 된 행은 ⚠ 표시 — 같은 타입의 대상 변수를 검색해서 고르거나 `— 건너뛰기 —`
   - 오른쪽 숫자: 스왑될 노드 수 (+인스턴스 내부라 건너뛸 노드 수)
4. **모드 매핑**: 소스 컬렉션 explicit mode가 걸린 노드가 있으면 모드 이름으로 자동 매칭, 직접 선택 가능
5. **미리보기**: 스왑될 바인딩 / 노드 / 매칭 안 돼서 건너뜀 / 인스턴스 내부라 건너뜀 / 기존 대상 모드 유지 건수
6. **적용** → 결과 리포트(성공·실패 사유·import 실패·건너뜀) → 자동 재스캔으로 남은 소스 참조 노드 수 표시
7. 전체 작업은 **Ctrl+Z 한 번**으로 되돌릴 수 있습니다

### 바인딩 해제

대상 드롭다운의 **⛓ 바인딩 해제 (현재 값 유지)**는 다른 변수로 바꾸는 대신 소스 컬렉션과의 연결을 끊습니다. 미리보기, 인스턴스 내부 포함(원본 우선/오버라이드), 리포트, 재스캔, Ctrl+Z 한 번으로 되돌리기는 스왑과 같습니다.

- 변수마다 `해제` / `— 건너뛰기 —` 선택
- 변수 바인딩: 연결만 끊고 지금 보이는 값이 고정값으로 남습니다. 컴포넌트 속성 바인딩은 현재 값을 속성에 직접 씁니다
- explicit mode: 소스 컬렉션 모드 지정만 해제합니다. 상위(부모/페이지) 모드를 따르게 되므로 외형이 바뀔 수 있습니다
- 그라디언트 stop은 바인딩만 빼고 현재 색을 남깁니다
- 스타일 경유 / 간접 alias는 스왑과 같은 이유로 건너뜁니다

### 인스턴스 내부 포함 (원본 우선, 안 되면 오버라이드)

스왑 패널의 **인스턴스 내부 포함**(기본 꺼짐)을 켜면 인스턴스 안쪽 바인딩도 처리합니다.

1. **원본 컴포넌트 수정 (로컬)** — 인스턴스 하위 노드 ID(`I<인스턴스>;<메인 쪽 노드>`, 중첩이면 `;`가 여러 개)로 각 레벨의 메인 컴포넌트 안 대응 노드를 찾습니다. **가장 안쪽 레벨부터 바깥으로** 올라가며, 메인이 이 파일의 로컬이고 대응 노드가 확실히 확인되고(존재·같은 타입·메인 안에 있음) 소스 변수를 갖고 있는 첫 레벨을 고칩니다.
   - 예: 로컬 `Card` > 원격 `Button` > `Label` → Button은 원격이라 건너뛰고 Card 메인 안의 Label을 수정
   - 같은 메인을 쓰는 인스턴스가 여러 개여도 원본은 한 번만 수정
   - 메인이 다른 페이지에 있으면 그 페이지를 `loadAsync()`로 불러온 뒤 처리
   - 수정 후 각 인스턴스의 바인딩을 다시 읽어서, 여전히 소스 변수면(인스턴스에 기존 오버라이드가 있던 경우) 그 인스턴스만 오버라이드로 처리
2. **인스턴스 오버라이드 (원격 라이브러리)** — 원격 라이브러리 컴포넌트이거나, 로컬 메인에서 대응 노드를 확실히 못 찾았거나, 로컬 메인에는 소스 바인딩이 없을 때. 인스턴스 하위 노드에 직접 씁니다.
   - ⚠ 이 속성은 오버라이드가 되어, 이후 라이브러리 업데이트가 반영되지 않습니다. 근본적으로는 원본 라이브러리에서 고치는 게 좋습니다.
   - 그룹 체크를 해제하면 통째로 제외되고 "인스턴스 내부라 건너뜀"에 사유와 함께 표시됩니다
   - Figma가 오버라이드를 허용하지 않으면 "오버라이드 실패: …"로 리포트하고 계속 진행합니다

미리보기와 결과 리포트 모두 **원본 컴포넌트 수정 (로컬)**(컴포넌트 이름 · 바인딩 수 · 인스턴스 수)과 **인스턴스 오버라이드 (원격 라이브러리)**(노드 목록 · 사유)로 나눠 보여줍니다.

### 스왑 규칙

| 상황 | 처리 |
|---|---|
| 일반 필드 / fills·strokes(단색) / effects / layoutGrids / 텍스트 부분 구간 / 컴포넌트 속성 | 스왑 |
| 숨김 노드 | 스왑 (숨김 노드 정리가 목적) |
| 인스턴스 **안쪽** 레이어 | 기본은 건너뜀 — "인스턴스 내부라 건너뜀". **인스턴스 내부 포함**을 켜면 아래 규칙으로 처리 (인스턴스 노드 자체는 항상 스왑) |
| 스타일 안에 바인딩된 변수 | 건너뜀 — "스타일 경유라 건너뜀" |
| 간접 alias (다른 컬렉션 변수가 소스를 참조) | 건너뜀 — 노드가 아니라 그 변수를 고쳐야 함 |
| 그라디언트 stop 색상 (fills/strokes) | 스왑 — 전용 헬퍼가 없어 stop의 `boundVariables.color`를 직접 써서 paint를 다시 넣고, **다시 읽어 확인**합니다. Figma가 반영하지 않으면 "그라디언트 stop 바인딩 변경을 반영하지 않았습니다"로 실패 처리 |
| explicit mode | 대상 컬렉션 모드 지정 후 소스 컬렉션 모드 해제 |
| 노드에 **이미 다른 대상 모드가 지정됨** | 기존 대상 모드를 유지하고 소스 모드만 해제. "기존 대상 모드 유지 — 외형 변경 가능"으로 따로 표시 (예: `Light → Dark`) |
| 스캔 이후 바인딩이 바뀐 노드 | 실패로 기록 ("다시 스캔하세요") |

- 대상 변수는 `importVariableByKeyAsync`로 key별 1회만 import합니다. 발행 시 숨김 처리된 변수는 import가 실패하며 리포트에 사유가 남습니다.
- 대상 라이브러리 컬렉션의 모드 목록은 teamLibrary API에 없어서, **explicit mode 매핑이 필요할 때만 미리보기 단계에서 대상 변수 1개를 import**합니다. 적용하지 않고 취소해도 대상 컬렉션이 파일에 등록된 상태로 남을 수 있습니다.
- 노드 하나가 실패해도 나머지는 계속 진행합니다.

## 구조

```
manifest.json      documentAccess: dynamic-page, permissions: teamlibrary
build.mjs          esbuild (target es2017) + ui.html 복사
ui.html            vanilla UI (Figma 테마 색상 변수 사용)
src/
  code.ts          엔트리: UI 메시지 라우팅, 스캔 오케스트레이션
  types.ts         공유 타입 + UI↔플러그인 메시지 프로토콜
  scanner.ts       노드 순회 & 원시 참조 수집 (200노드마다 양보)
  resolver.ts      변수 → 컬렉션 → 라이브러리 해석 (ID별 캐시), 스타일 확장, alias 추적
  rescan.ts        컬렉션 단위 재스캔 (나열된 노드만 다시 읽고 전체 결과에 병합)
  ranking.ts       rankGroup() 그룹 판정 + compareNodeRefs() 정렬
  actions.ts       노드 액션 (현재: 이동/선택)
  swap/
    types.ts       스왑 데이터 타입
    matcher.ts     변수/모드 매칭 (순수)
    planner.ts     미리보기 계획 생성 (순수, Figma 수정 없음)
    session.ts     Figma에서 소스/대상 정보 수집 + 캐시 → matcher/planner 호출
    applier.ts     실제 적용 (바인딩 종류별 API, 원본→재확인→오버라이드, 양보, commitUndo)
    instances.ts   인스턴스 하위 노드 ID → 레벨별 메인 쪽 대응 노드 ID (순수)
    bindings.ts    BindingLoc 위치의 현재 바인딩 읽기 (재확인용)
test/
  mock-figma.test.ts  스캔/해석/정렬 end-to-end
  swap.test.ts        매칭·계획·적용 end-to-end
  swap-instances.test.ts  인스턴스 내부: 원본 수정 / 오버라이드 분류·적용
```

## 확장 포인트: 정리 기능

바인딩 해제·모드 리셋 같은 정리 기능을 추가할 때:

1. `src/types.ts`의 `UiToPlugin`에 메시지 추가 (예: `{ type: 'reset-mode'; nodeId; collectionId }`)
2. `src/actions.ts`에 구현 추가 — `node.clearExplicitVariableModeForCollection(collection)`, `node.setBoundVariable(field, null)` 등
3. `src/code.ts`의 `onmessage` switch에 라우팅 추가
4. 결과 데이터에는 이미 `nodeId`, `collectionId`, 바인딩 위치(`details`)가 있으므로 UI 행에 버튼만 붙이면 됩니다

## 알려진 한계

- 원격 변수의 alias 대상이 파일에 import되지 않았으면 `getVariableByIdAsync`가 null을 반환해 간접 참조가 누락될 수 있습니다.
- 전체 페이지 스캔은 각 페이지를 `page.loadAsync()`로 순차 로드합니다 (진행률을 페이지 단위로 보여주기 위해 `loadAllPagesAsync` 대신 사용).
- 매우 큰 파일에서는 텍스트 노드의 `getStyledTextSegments` 호출이 스캔 시간의 대부분을 차지할 수 있습니다.

## License

[MIT](LICENSE)
