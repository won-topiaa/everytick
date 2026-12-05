# everytick-web 내부 Git & 회귀 방지 협업 가이드

`everytick-web`은 외부 SSH를 열지 않고 AWS SSM + S3 기반으로 운영되는 내부 Git 시스템을 사용합니다.

## 저장소 구조
- **프랑크푸르트 Primary (`et-node`, `i-09f0f04863ca19423`)**
  - 원본 Bare 저장소: `/opt/everytick/git/everytick-web.git` (`main` 브랜치)
  - 동기화 워킹 트리: `/opt/everytick/src`
- **도쿄 Standby (`et-web`, `i-0016f08d50866db2d`)**
  - 자동 미러 Bare 저장소: `/opt/everytick/git/everytick-web.git` (`et-git-mirror.timer`로 5분마다 자동 동기화 + 푸시/배포 시 즉시 동기화)
  - 미러 워킹 트리: `/opt/everytick/src`
- **S3 전송 번들**: `s3://everytick-deploy-230167091759-apne1/transfer/state/git/` (`everytick-web.bundle`, `HEAD.json`)

## 자동 회귀/충돌 방지 안전장치
1. **Force-push & 삭제 차단 (`pre-receive`)**: `main` 브랜치와 `release/*` 태그는 fast-forward만 허용됩니다. 동료 커밋을 덮어쓸 수 없으며 최신 `main`을 `pull` + `rebase`해야만 푸시 가능합니다.
2. **시크릿·DB 유출 차단 (`pre-receive`)**: `.env*`, `*.sqlite*`, 개인키, Resend/Anthropic/AWS API 키, `node_modules/`, `.next/`가 포함된 커밋은 자동 거절됩니다.
3. **자동 테스트 & 타입체크 게이트 (`pre-receive`)**: `main` 푸시 시 서버가 격리 환경에서 전체 단위 테스트(`npm test`, 1,015+개)와 `npx tsc --noEmit`을 실행하며, 하나라도 실패하면 푸시가 거절됩니다.
4. **동시 푸시 직렬화 (`flock`)**: 두 명이 동시에 푸시해도 `/var/lock/et-git-receive.lock`으로 순차 검증됩니다.
5. **배포 게이트 + 자동 롤백 (`install-terminal.sh`)**: 배포 시 `npm test` → `next build` → 부하 테스트 게이트(`loadtest.mjs`) → `everytick-verify.sh` 에셋 검증을 모두 통과해야 라이브 전환되며, 실패 시 이전 릴리스로 자동 롤백됩니다. 프랑크푸르트에서 검증된 동일 아티팩트를 도쿄 예비서버에 그대로 배포하므로 두 리전 코드가 절대 어긋나지 않습니다.

## 동료 협업 명령어 (`deploy/et-git.sh`)
사전 요구사항: AWS CLI 인증(`et-node`/`et-web` SSM + S3 권한), `git`, `python3`.

```bash
# 1. 최초 클론
bash deploy/et-git.sh clone everytick-web
cd everytick-web

# 2. 작업 전 최신 main 받기 (fast-forward only)
bash deploy/et-git.sh pull

# 3. 기능 브랜치에서 작업 후 main 위로 리베이스 & 푸시
git checkout -b feat/my-change
# ... 수정 및 커밋 ...
bash deploy/et-git.sh pull
git rebase origin/main
bash deploy/et-git.sh push

# 4. 프랑크푸르트 + 도쿄 Git/라이브 릴리스 일치 상태 점검
bash deploy/et-git.sh status

# 5. 라이브 배포 (프랑크푸르트 빌드/검증 -> 도쿄 동일 아티팩트 배포 -> CloudFront 무효화)
bash deploy/et-git.sh deploy main

# 6. 긴급 롤백 (프랑크푸르트 + 도쿄 동시 이전 릴리스 복구)
bash deploy/et-git.sh rollback
```

## 주식 Ask 서버 설정

Ask는 기본 비활성입니다. web 서비스의 `ANTHROPIC_API_KEY`와
`EVERYTICK_ASK=on`이 모두 필요하며, 기존 `alphaRefuse` 게이트를 API에도 적용합니다.
주식·Pre-IPO 여부와 회사/티커는 서버의 기존 검증 목록에서 결정합니다.
클라이언트가 보낸 종목 분류로 meme의 유료 호출을 허용하지 않습니다.

질문은 서버가 검증한 지갑 세션(`et_session`) 사용자만 할 수 있습니다(비로그인 POST는 401).
한도는 `DATA_DIR/ask-usage.sqlite`에 원자적으로 저장되어 재시작 후에도 유지됩니다.

- `EVERYTICK_ASK_PER_WALLET`: 지갑당 UTC 하루 질문 수(기본 10).
- `EVERYTICK_ASK_DAILY`: 이 서버의 UTC 하루 질문 몫. 설정하지 않거나 0이면 Ask는 꺼집니다.
- `EVERYTICK_ASK_MONTHLY_USD`: 이 서버의 UTC 월 비용 몫. 설정하지 않거나 0이면 Ask는 꺼집니다.
  실제 응답 usage(입력, 캐시 쓰기/읽기, 출력 토큰)와 웹검색 1회당 $0.01로 누적하고,
  진행 중 질문은 질문당 상한 $0.025를 미리 예약합니다. 상한에 닿으면 다음 달까지 질문을 받지 않습니다.
- `EVERYTICK_ASK_SEARCH=off`: 웹검색을 끄고 DATA만으로 답합니다.

두 서버는 DB를 공유하지 않으므로 사이트 합계(하루 1,000회, 월 $30)는 서버별 몫의 합으로 보장합니다.
프랑크푸르트(primary) 1000/$30, 도쿄(standby) 0/0이 기본 배분이며, 장기 failover 때는
운영자가 남은 몫을 도쿄로 옮깁니다(합계가 사이트 한도를 넘지 않게).
연속 제한은 지갑과 IP 각각 5회 후 5분당 1회입니다. 같은 첫 질문은 5분 동안 캐시로 답하고
하루 횟수를 차감하지 않습니다. 공급자 응답 없이 실패한 질문은 횟수를 돌려줍니다.
모델은 `claude-haiku-5-5`, 최대 출력 500토큰(thinking 끔), 자동 재시도 없음입니다.
웹검색(`web_search_20250305`, 질문당 1회)은 DATA에 없는 사실에만 쓰며, 가격·수익률·거래량은 DATA만 씁니다.
검색이 거부되면 1시간 동안 검색 없이 답합니다. 출처 링크는 https만, 최대 5개입니다.

답변은 교육적 설명만 제공하며 기존 답변 규칙과 뉴스 출처 표시를 유지합니다.
신고는 질문별 DATA를 1시간 메모리에 보관하고 `ask-reports.jsonl`에 기록합니다
(IP·지갑 미저장, 파일 5 MB 제한).

비밀 저장·전송 및 운영 활성화에는 사전 승인이 필요합니다. 승인된 경우에만
기존 IAM 권한으로 리전별 SecureString을 사용하고, 서버는 값 출력 없이
root 전용 환경파일(0600)에 원자적으로 반영해야 합니다. 키를 Run Command
명령 문자열, 셸 인자, 로그, Git 또는 배포 아티팩트에 넣지 않습니다.
기존 환경·서비스 설정은 보존하며, 실패 시 이전 환경파일과 릴리스를 복구합니다.
새 파라미터 삭제만으로 이미 로드된 프로세스의 키가 제거되지는 않으므로,
롤백 시 web 프로세스의 환경도 복구해야 합니다.
