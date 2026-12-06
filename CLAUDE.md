# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 개요

탁구장 녹화기(PM-04S)의 RTSP 영상을 YOLO로 분석해 **현재 사람 수**만 세고, 그 숫자를 휴대폰·홈페이지에 보여주는 프로그램. 탁구장 PC에 재능 기부로 설치하므로 가볍고 안정적이어야 한다.

원본 명세는 `탁구장 인원 세기 – Claude Code 작업 문서.html`(claude.ai 문서를 저장한 파일)이다. 실제 본문은 `…_files/lfile-frame.*.html` 안에 있다. 요구사항, 초기 코드, 검증 체크리스트, 보안 주의사항이 모두 여기에 있으니, 판단이 애매하면 이 문서를 기준으로 한다.

현재 상태 (2026-12-06 저녁 기준):
- 녹화기는 로그인이 필요하다. 아이디와 비밀번호는 사용자가 `config.json`에 넣어 두었다(내용을 출력하지 말 것). 실제 RTSP 연결과 인원 세기는 동작을 확인했다.
- 스트림은 H.265, 1920x1080이다. 30fps로 보고되지만 실제로는 약 10fps다. Mac(M1)에서 디코딩은 1코어의 약 15%를 쓴다.
- 서브스트림은 찾지 못했다. `live_04_sub`, `live_04s`, `live_05`~`08` 등은 모두 `404 Stream Not Found`였다. 녹화기에는 외부에서 접속할 수 있는 웹 설정 페이지가 없다.
- 실험 결과 (2026-12-05~06): 가장 정확했던 방식은 yolo11m에 안쪽 영역(x 850~1920, y 0~680) 확대와 TTA(`augment=True`)를 더하고 NMS로 합친 것이다. 21:09에 실제 9명일 때 중앙값 9명, 15:34에 실제 2명일 때 2명으로 셌다. M1에서 한 장에 약 1.6초가 걸린다. 머리 검출 모델(Idiap/HeadTracking)은 붐빌 때는 좋았지만 사람이 적을 때 놓쳤고, 라이선스가 CC BY-NC 4.0이라 설치용으로 쓸 수 없어 제외했다. 실험 중 저장했던 카메라 화면은 모두 삭제했다.
- **인원 집계 방식은 중앙값으로 확정했다 (사용자 결정, 2026-12-06).** 실제 2명일 때 같은 검출 결과로 7분간(245장) 비교했다. 중앙값(30초 창)은 100% 2명으로 맞혔다. ByteTrack은 평균 +2.8명(최대 10명)으로 셌다. 몇 초 간격 프레임에서는 빠르게 움직이는 선수를 놓치고 새 추적을 만들기 때문이다. 자리 기억(45초 유지)은 평균 +0.8명이었다. 추적 계열은 다시 시도하지 말 것. ByteTrack을 불러올 때 ultralytics가 `lap`을 자동 설치했지만, 쓰지 않으므로 requirements에는 넣지 않았다.
- 정확도: 기본값은 yolo11m + imgsz 1920(원본 그대로, 2026-12-06 사용자 결정) + conf 0.4 + interval 5초(2026-12-06 사용자 결정)이다 (같은 날 s에서 m으로 바꿈. 사람이 적을 때는 s·m·x가 중앙값 기준 97~100%로 비슷했고, x는 붐빌 때도 m보다 낫지 않으면서 5배 느렸다). 5~6명이 있던 시점에 yolo11n(640이든 960이든)은 유리 칸막이 뒤 사람을 놓쳐 2~4명으로 셌고, yolo11s 960은 4~6명(중앙값 5.5)으로 셌다. 남은 문제는 세 가지다. 붙어 선 사람이 한 상자로 합쳐지고, 허리를 숙인 사람을 놓치며, 왼쪽 유리 안의 형체(0.46~0.55)가 반사인지 실제 사람인지 사용자 확인이 필요하다. 반사라면 제외 영역 설정이 필요하다.
- **보류(사용자 요청)**: 끊김·멈춤 후 재연결 테스트와 장시간 메모리 테스트. 중간까지의 결과는 이렇다. 연결이 끊기면 약 8초 만에 감지해 `disconnected`로 쓰고 10초마다 재연결을 시도했다. 메모리는 4분 동안 약 520MB로 일정했다. 재연결 성공, 멈춤 감지(15초 기준), 장시간 메모리는 아직 확인하지 않았다. 테스트 방법은 로컬 TCP 중계 서버를 두고 `PC_RTSP_URL=rtsp://127.0.0.1:<port>/live_04`로 실행한 뒤, 중계 서버를 죽이거나 전달을 멈추는 것이다.
- 받는 서버는 Cloudflare Workers + D1으로 정했다(사용자 결정 2026-12-06; fly.io는 로그인한 계정이 체험 종료라 카드가 필요해서 제외). 주소는 `https://pingpong-count.hongjeme.workers.dev`, 코드는 `worker/`(src/index.js, schema.sql, wrangler.toml)다. D1에는 `latest`(지금 값 1줄)와 `slots`(10분 단위 n/sum/max/min/down)를 두고, `/stats.json?unit=hour|day|week|month|quarter|half|year|weekday_hour`로 한국 시간 기준 집계를 낸다. 토큰은 Worker secret `API_TOKEN`과 `config.json`의 `api_token`에 같은 값으로 들어 있다(출력하지 말 것). KV는 무료 쓰기가 하루 1,000번이라 쓰지 말 것. 무료 요청 한도(하루 10만)를 넘지 않게 인원 페이지는 15초마다 읽는다.
- Cloudflare는 Python 기본 User-Agent(`Python-urllib`)를 403(error 1010)으로 막는다. 그래서 `Poster`가 `User-Agent: PingPongPeopleCounter/1.0`을 붙인다.
- 시작 직후 30초 동안은 프레임이 없어도 `disconnected`가 아니라 `starting`으로 둔다(재시작마다 통계에 가짜 끊김이 쌓이지 않게).
- 페이지 구분 (2026-12-06 사용자 요청): `/`는 회원용 대시보드, `/admin/`은 관계자용 대시보드다(같은 파일 `web/dashboard.html`, 디자인은 사용자가 준 `탁구장 인원 대시보드 디자인.pdf`). 관계자용은 HTTP Basic 비밀번호(Worker secret `ADMIN_PASSWORD`, 사용자가 직접 설정)로 막는다. 비밀번호를 정하기 전에는 누구나 열린다(사용자 요청). 막을 때, 기간별 통계 `/admin/stats.json`도 같은 비밀번호가 필요하다. 회원용은 `/public.json`(오늘 10분 단위, 최근 30일 요일×시간대)과 `/now.json`만 쓴다. 혼잡도 기준은 한산 0~4, 보통 5~9, 붐빔 10명~.
- `/now`는 사람이 읽는 문장 페이지다(사용자 요청: "현재(시각) 홍제미탁구장엔 대략 N명의 회원이 있습니다."). 30초마다 새로고침하고 "약 N초 전에 받은 숫자(최대 약 45초 전)"를 표시한다. 서버에서 문장을 만들어 넣으므로 자바스크립트 없이도, 메신저 미리보기(og:description)에도 보인다. 이름은 wrangler.toml의 `PLACE_NAME`. `/now.txt`는 같은 문장 글자만, 숫자 카드는 `/card`.
- 상태 구분: PC는 정상 종료(창 닫기·Ctrl+C·SIGTERM/SIGBREAK) 때 `stopped`를 보낸다(`Poster.send_now`, 최대 3초). D1 `latest`에는 `since`(상태 시작 시각), `last_ok_count`/`last_ok_at`(마지막으로 센 값)이 있다(schema.sql 끝의 ALTER, 운영 DB에는 2026-12-06 적용). **측정하지 못할 때는 지난 숫자를 보여 주지 않고 상태만 그대로 쓴다(사용자 지시 2026-12-06: "썩은 정보" 금지).** 0명이면 0명, 프로그램 종료면 "측정 안 함", 카메라 끊김이면 "카메라 연결 안 됨", 2분 넘게 소식이 없으면 "측정 못함". 종료(`stopped`) 기록이 있으면 그것을 먼저 보여 준다. 시험할 때 `&`로 띄운 프로세스는 SIGINT를 무시하므로 SIGTERM으로 끈다.
- 회원 배포는 PWA로 한다(사용자 결정 2026-12-06, 앱은 만들지 않음). `/manifest.webmanifest`, `/sw.js`, `/icons/*.png`(web/icons, wrangler `Data` 규칙). 서비스 워커는 아무것도 저장하지 않고, 인터넷이 끊기면 "연결 안 됨" 안내만 보여 준다(옛 숫자 금지). 대시보드는 받아 오기에 실패하면 "확인 못함"으로 바꾸고, 다시 화면에 나타나면 바로 새로 받는다.
- 대시보드는 바깥 라이브러리 없이 SVG로 그리고, 색은 한 가지 파랑(막대)과 같은 파랑의 순차 단계(히트맵)만 쓴다. `?theme=light|dark`로 색 모드를 고정해 볼 수 있다. 히트맵 시간 축은 기록이 없는 새벽을 맨 뒤로 돌린다.
- 사각지대 (2026-12-06 21:5x 실측): 오른쪽 끝 테이블 **안쪽 자리**에 앉은 사람은 앞사람과 화면 가장자리에 가려 YOLO가 후보로도 잡지 못한다(실제 5명, 센 값 3명). conf 0.25, 겹침 허용 0.85, 그 영역 확대(+TTA) 모두 3명 그대로였다. 설정으로는 해결되지 않으며, 그 자리를 비추는 다른 카메라 채널을 함께 쓰는 것만 남은 방법이다(사용자 결정 전).
- GitHub 비공개 저장소 `l1ll2lll3/pingpong-people-counter`(main)에 올려 두었다. 커밋 전에 비밀번호·토큰·녹화기 IP가 스테이징된 파일에 없는지 검사한다. 녹화기 IP가 기록에 남지 않게 저장소를 한 번 새로 만든 적이 있다(사용자 요청).
- 지금 탁구장 PC에는 아직 설치하지 않았다. 이 Mac에서 프로그램을 켤 때만 Cloudflare로 숫자가 간다. D1의 `slots`에는 2026-12-06 17~18시대 시험 기록이 조금 있다(운영 전에 지울지 사용자에게 물어볼 것).
- 아직 안 한 것: Windows 실제 설치와 CPU 측정, 홈페이지에 붙이기(링크·iframe·스크립트 중 선택), 재연결·장시간 메모리 테스트(보류).

## 환경

- RTSP: 주소는 `config.json`의 `rtsp_url`에만 둔다(코드·문서·저장소에 실제 IP와 포트를 쓰지 말 것, 사용자 요청 2026-12-06). 형식은 `rtsp://<IP>:<포트>/live_04` (채널 4, 채널 형식 `live_01`, `live_02` …). 인증 없이 VLC 재생 확인됨. 안 되면 `rtsp://admin:<비밀번호>@…` 형식 시도
- 개발: Mac (GPU 없음) / 최종 실행: **Windows** (GPU 없음). 둘 다 CPU 전용이다. 문서는 `yolo11n` 기준이었지만, 정확도 때문에 사용자 결정으로 `yolo11m`을 쓴다. CPU 사용률은 Windows 기준으로 낮게 유지
- 경로는 `pathlib` 등 OS 독립 방식으로 작성

## 명령어

```bash
uv venv --python 3.12 .venv && VIRTUAL_ENV=.venv uv pip install -r requirements.txt   # Mac (시스템 python3는 3.9라 uv 사용)
.venv/bin/python person_counter.py          # config.json의 rtsp_url 필요. 콘솔에 "연결됨", "순간 N명 / 현재 인원 N명" 출력
.venv/bin/python person_counter.py --show   # 영상 창: 녹색 상자·시각·인원 (q로 종료, Windows는 show.bat)
.venv/bin/python person_counter.py --quiet  # 매초 출력 끔 (자동 실행용)

# 받는 서버 (worker 폴더, Cloudflare 로그인은 사용자가 터미널 앱에서 `npx wrangler login`)
cd worker && npx wrangler deploy              # 배포
npx wrangler dev --port 8787                  # 이 Mac 시험 (.dev.vars의 API_TOKEN=test-token, 로컬 D1)
npx wrangler d1 execute pingpong-count --remote --command "SELECT * FROM latest"
```

테스트 스위트는 없다. 검증은 실제 RTSP로 실행해서 한다. 휴대폰 페이지는 `curl localhost:8080/count.json`으로 확인한다. Windows 쪽은 `setup.bat`(설치), `run.bat`(실행), `install_task.ps1`(작업 스케줄러 등록, 관리자 PowerShell)을 쓴다.

첫 실행 때 ultralytics가 `yolo11m.pt`를 자동으로 내려받는다. 연결이 안 되면 같은 주소를 VLC에서 먼저 열어 본다. OpenCV가 RTSP를 못 열면 `opencv-python-headless`로 바꾸거나 버전을 조정한다.

## 구조 (person_counter.py)

한 파일짜리 루프 프로그램이다. 설정 우선순위는 `DEFAULTS` → `config.json`(git에 넣지 않음, 예시는 `config.example.json`) → 환경변수 `PC_*`이다. `config.json`에 모르는 키가 있으면 시작하지 않는다. 그러니 새 설정을 추가할 때는 `DEFAULTS`에 먼저 넣는다.

- 시작할 때 `os.chdir(BASE)`를 한다. 작업 스케줄러는 System32에서 실행하므로, 상대경로(모델, count.json, logs)를 모두 스크립트 폴더 기준으로 맞추기 위해서다.
- `OPENCV_FFMPEG_CAPTURE_OPTIONS=rtsp_transport;tcp`는 **`import cv2`보다 먼저** 설정해야 효과가 있다.
- 로그 두 종류: `counter`(콘솔과 `logs/`의 회전 파일)와 `counter.tick`(매초 인원 출력, 콘솔 전용, `--quiet`로 끔). RTSP 주소는 `mask_url`로 비밀번호를 가린 뒤 기록한다.
- `State`가 `count.json`(`{"count","status","updated"}`)을 쓰고, 내장 웹서버 스레드가 같은 값을 읽는다. 웹서버는 `/`(web/index.html)와 `/count.json`만 내보낸다. `web/index.html`은 Cloudflare Worker도 같이 쓴다. `Poster`는 별도 스레드로 POST를 보내서 분석 루프를 막지 않는다.
- 영상 받기는 `FrameReader` 스레드가 맡는다. 여기서 `grab()`을 쉬지 않고 불러 녹화기 연결과 재연결(열기 실패 시 10초, 끊긴 뒤 5초)을 관리한다. `grab()`이 30회 연속 실패하거나 15초 동안 성공이 없으면 끊긴 것으로 본다. 분석 루프는 `interval`마다 `reader.get()`으로 최신 프레임 한 장을 요청하고, 이때만 `retrieve()`(이미지 변환)를 한다.
- 분석은 `count_loop` 스레드에서 한다. `--show`이면 메인 스레드가 `show_window`로 영상 창을 그린다(macOS는 창을 메인 스레드에서만 그릴 수 있다). 이때 `FrameReader(keep_latest=True)`가 모든 장면을 이미지로 바꿔 `latest()`로 내준다. 녹색 상자는 마지막 분석 결과이고, 한글은 PIL로 영상 위에 검은 테두리 글자로 쓴다(불투명 띠로 덮으면 화면 맨 위의 사람이 가려진다는 사용자 지적). 영상은 1280×720 안으로 줄여 창에서 잘리지 않게 한다(글꼴은 `FONT_CANDIDATES`: Windows 맑은 고딕, Mac 애플 SD 고딕). 창 제목은 Windows에서 깨지지 않게 영어로 둔다. 분석 스레드가 예외로 죽으면 `os._exit(1)`로 끝내서 작업 스케줄러가 다시 시작하게 한다. 포트 8080이 이미 쓰이고 있으면 휴대폰 페이지 없이 계속 센다.
- **받기와 분석을 합치지 말 것.** 분석하는 동안 `grab()`을 멈추면 녹화기가 연결을 끊는다(2026-12-06 실측: 한 장에 2~3초 걸리는 분석이면 2장 뒤 끊김, 분리한 뒤에는 60초 동안 끊김 0회).
- 추론: `model.predict(classes=[0])`로 사람만 검출하고, 최근 `SMOOTH_N`회 값의 중앙값을 현재 인원으로 쓴다.
- 출력: `count.json`을 임시 파일에 쓴 뒤 `os.replace`로 원자적으로 교체한다. 끊기면 `status: "disconnected"`, `count: null`로 쓰고, 그때는 POST 주기를 기다리지 않고 바로 보낸다.
- Windows 파일 인코딩: `.bat`은 ASCII + CRLF로 둔다(한글은 깨짐). `.ps1`은 UTF-8 **BOM** + CRLF로 둔다(PowerShell 5.1은 BOM이 없으면 cp949로 읽음).

PC가 버거우면 `interval`을 늘리고 → `imgsz` 960 → `model` `yolo11s.pt` 순서로 낮춘다. 무엇을 왜 바꿨는지 설명한다.

## 남은 작업 (문서 4장 순서)

1. ~~실제 RTSP로 실행해 검증~~ (완료)
2. ~~`--show`로 정확도 점검·조정~~ (완료, yolo11m + 원본 크기 + 중앙값)
3. CPU 사용률과 프레임당 처리 시간 측정: Mac은 완료(한 장 약 1초). **Windows 탁구장 PC에서 측정 필요**
4. 장시간 안정성(끊긴 뒤 재연결, 메모리): **보류(사용자 요청)**
5. ~~자동 실행 등록, 휴대폰 페이지~~ (완료. 인터넷용은 Cloudflare Worker)
6. ~~Windows 설치 절차 README~~ (완료)

## 제약 조건

- 영상과 프레임은 저장하지 않고 인원 숫자만 사용한다. 출입 누적 집계는 하지 않는다.
- 비밀번호, API 토큰, RTSP 인증 정보, 녹화기 IP는 코드·문서·저장소에 쓰지 않고 `config.json`이나 환경변수, Worker secret에만 둔다. `config.json` 내용은 출력하지 않는다.
- 홈페이지 연동은 탁구장 PC에 외부 접속용 포트를 열지 않고, PC가 숫자만 서버로 보내는(push) 방식으로 한다. 전송은 10~30초에 한 번이면 충분하다. 표시하는 쪽은 마지막 갱신이 2분 넘게 없으면 "확인 불가"로 보여 준다. 받는 쪽은 Cloudflare Workers + D1로 구현했다(위 '현재 상태' 참고). 홈페이지에 어떻게 붙일지는 아직 정하지 않았다.
- 녹화기는 자동 할당 공인 IP라 주소가 바뀔 수 있다. 그러니 RTSP 주소는 쉽게 바꿀 수 있는 설정값으로 둔다.
