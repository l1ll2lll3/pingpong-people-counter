# 탁구장 현재 인원 세기

탁구장 녹화기(PM-04S)의 RTSP 영상에서 5초마다 화면 한 장을 꺼내 YOLO로 **지금 있는 사람 수**를 셉니다.
그 숫자를 휴대폰 페이지와 홈페이지에 보여 줍니다. 영상과 화면은 저장하지 않고, 숫자만 내보냅니다.

![사람 세는 화면 예시: 녹색 상자가 YOLO가 찾은 사람이고, 얼굴은 모자이크 처리](docs/example.jpg)

*`show.bat`(또는 `--show`)으로 띄운 영상 창의 예시입니다. 녹색 상자는 YOLO가 찾은 사람입니다. 이 그림은 README용으로 얼굴을 모자이크했고, 실제 창에는 모자이크가 없습니다.*

```
[녹화기] ──RTSP──▶ [탁구장 PC: person_counter.py] ──▶ count.json
                                                   ├──▶ 휴대폰 페이지 (같은 와이파이, http://PC주소:8080)
                                                   └──▶ 홈페이지 서버로 숫자만 전송 (선택)
```

## 동작 방식

1. 녹화기와 RTSP 연결 하나를 계속 유지하며 영상(1920×1080, 초당 약 10장)을 받습니다. 받는 쪽이 멈추면 녹화기가 연결을 끊기 때문에, 받기는 별도 스레드에서 쉬지 않고 합니다.
2. 5초마다(`interval`) 그 순간의 화면 한 장을 꺼냅니다. 화면은 메모리에만 있고 저장하지 않습니다.
3. YOLO(`yolo11m`)가 원본 크기 그대로(`imgsz` 1920) 사람을 찾습니다. 사람일 확률이 0.4(`conf`) 이상인 상자만 셉니다.
4. 최근 12장(`smooth_n`, 1분) 중 **세 번째로 큰 값**(`smooth_rank`)을 현재 인원으로 씁니다. 3장(약 15초) 이상 보인 사람은 세고, 한두 장만 잘못 잡힌 값은 걸러집니다.
5. 숫자를 `count.json`에 쓰고, 휴대폰 페이지와 홈페이지로 내보냅니다. 연결이 끊기면 "확인 불가"로 표시합니다.

## 파일

| 파일 | 내용 |
|---|---|
| `person_counter.py` | 본 프로그램 (한 파일) |
| `requirements.txt` | 필요한 Python 패키지 목록 |
| `config.example.json` | 설정 예시. `config.json`으로 복사해서 고쳐 씀 |
| `web/index.html` | 회원 첫 화면 `/` (날짜·시각·공휴일·날씨, 지금 인원·혼잡도·평소 비교). 보고 있는 동안 30초마다, 10분 뒤 멈춤 |
| `web/stats.html` | 회원 통계 `/stats` (오늘 흐름, 요일×시간대, 날씨와 인원). 열 때 한 번만 받음 |
| `web/admin.html` | 관계자 화면 `/admin/` (점검, 기간별 추이). 비밀번호를 거쳐 Worker가 내보냄 |
| `web/dash.css`, `web/dash.js` | 위 세 화면이 같이 쓰는 모양과 동작 |
| `web/card.html` | 숫자 카드. 탁구장 PC 내장 페이지(`:8080`, 15초마다 계속)와 Cloudflare `/card`(30초마다, 10분 뒤 멈춤)가 같이 씀 |
| `web/sw.js`, `web/manifest.webmanifest`, `web/icons/` | 홈 화면 앱(PWA). `web/`는 Cloudflare 정적 파일로 나감 (`.assetsignore`, `_headers`) |
| `setup.bat` | Windows 설치 (가상환경 만들기, 패키지 설치, `config.json` 만들기) |
| `run.bat` | Windows에서 창 없이 실행 |
| `show.bat` | Windows에서 영상 창을 띄워 실행 (녹색 상자, 시각, 현재 인원) |
| `install_task.ps1` | 부팅 시 자동 실행 등록 (작업 스케줄러) |
| `docs/TUTORIAL.md` | `person_counter.py` 따라 읽기: 라이브러리, YOLO 모델, 구조와 설계 이유 |
| `docs/SCREENS.md` | 회원·관계자 화면의 숫자·그래프·문구가 각각 무엇인지 |
| `docs/KAKAO.md` | 단톡방 공지 문구와 미리보기 그림(`web/og.png`), 올리는 순서 |
| `docs/TEST.md` | 고장 상황별 동작, 회원·관계자 안내 문구, 시험 방법과 결과 |
| `docs/DB.md` | D1 데이터베이스 표 구조와 용량(1년에 얼마나 커지는지, 무료 한도와 비교) |
| `worker/` | 인터넷의 받는 서버 (Cloudflare Workers + D1). 아래 "홈페이지 연동" 참고 |
| `docs/example.jpg` | README 예시 그림 (얼굴 모자이크) |

실행하면 `count.json`, `logs/person_counter.log`(1MB×4개까지만 보관), 모델 파일(`yolo11m.pt`)이 생깁니다.

## 설치 전 준비

- **녹화기 정보**: RTSP 주소(형식: `rtsp://<녹화기 IP>:<RTSP 포트>/live_04`, 채널은 `live_01`, `live_02` …). 녹화기 설정 화면이나 설치 업체에 확인합니다, 로그인 아이디와 비밀번호
- **PC**: Windows 10/11 64비트 권장. GPU는 필요 없습니다. 메모리 4GB 이상, 디스크 여유 2GB 이상
- **인터넷**: 설치할 때 패키지(약 1GB)와 모델 파일(약 40MB)을 내려받습니다
- 먼저 VLC(*미디어 → 네트워크 스트림 열기*)로 RTSP 주소가 열리는지 확인해 두면 문제를 찾기 쉽습니다

## Windows 설치 (탁구장 PC)

### 1. Python 3.12 설치

https://www.python.org/downloads/ 에서 **Python 3.12** Windows installer (64-bit)를 받아 설치합니다.
- 설치 첫 화면에서 **Add python.exe to PATH**를 체크합니다.
- `py` 런처는 기본으로 함께 설치됩니다. 명령 프롬프트에서 `py -3.12 --version`이 나오면 됩니다.

### 2. 프로그램 받기

둘 중 하나로 받습니다.
- **Git이 있으면**: `git clone <이 저장소 주소> C:\PeopleCounter`
- **Git이 없으면**: GitHub 저장소 화면의 *Code → Download ZIP*으로 받아 `C:\PeopleCounter`에 풉니다.

경로에 한글이나 공백이 없는 곳을 권장합니다. Mac에서 복사해 온다면 `.venv` 폴더는 빼고 복사합니다.

### 3. 설치 (`setup.bat`)

`setup.bat`을 더블클릭합니다. 아래 일을 자동으로 합니다. 몇 분 걸립니다.
1. 가상환경(`.venv`)을 만듭니다.
2. `requirements.txt`의 패키지를 설치합니다.
3. `config.example.json`을 복사해 `config.json`을 만듭니다.

### 4. 설정 (`config.json`)

`config.json`을 메모장으로 열어 녹화기 정보를 적고 저장합니다.

```json
{
  "rtsp_url": "rtsp://<녹화기 IP>:<RTSP 포트>/live_04",
  "rtsp_user": "녹화기 아이디",
  "rtsp_password": "녹화기 비밀번호",
  "model": "yolo11m.pt",
  "conf": 0.4,
  "imgsz": 1920,
  "interval": 5,
  "api_url": "",
  "web_port": 8080
}
```

- 탁구장 PC는 녹화기와 같은 공유기에 있으므로, `rtsp_url`에는 녹화기의 **내부 IP**(예: `192.168.0.x`)를 쓰는 것이 좋습니다. 인터넷 대역폭을 쓰지 않습니다.
- 비밀번호에 특수문자가 있어도 그대로 적으면 됩니다.
- 다른 항목은 아래 "설정 항목"을 참고합니다.

### 5. 시험 실행

- **`run.bat`**: 창 없이 셉니다. 콘솔에 `연결됨 (1920x1080, 30fps)`과 `순간 N명 / 현재 인원 N명`이 5초마다 나오면 정상입니다.
  처음 실행할 때 모델 파일 `yolo11m.pt`(약 40MB)를 자동으로 내려받습니다.
- **`show.bat`**: 영상 창을 띄웁니다. 사람마다 녹색 상자, 왼쪽 위에 현재 시각과 현재 인원이 나옵니다.
  녹색 상자는 5초마다 새로 그려지므로 움직이는 사람과는 조금 어긋날 수 있습니다. `q`, Esc, 창 닫기로 끝냅니다.

둘 다 콘솔 창을 닫으면 끝납니다. 확인했으면 닫고 다음 단계로 갑니다.

### 6. 부팅 시 자동 실행 등록

시작 메뉴에서 **PowerShell을 관리자 권한으로** 열고 아래를 실행합니다.

```powershell
cd C:\PeopleCounter
powershell -ExecutionPolicy Bypass -File install_task.ps1
```

- 바로 시작하고, 이후로는 로그인하지 않아도 부팅 1분 뒤 자동으로 시작합니다.
- 프로그램이 죽으면 1분 뒤 다시 시작합니다.
- CPU 우선순위를 "보통보다 낮음"으로 두어 다른 작업을 방해하지 않습니다.
- 휴대폰 페이지 포트(8080)는 같은 공유기 안에서만 열립니다 (방화벽 규칙 `LocalSubnet`). 인터넷에는 열지 않습니다.
- 상태는 *작업 스케줄러 → PingPongPeopleCounter*와 `logs\person_counter.log`에서 확인합니다.
- 해제: `powershell -ExecutionPolicy Bypass -File install_task.ps1 -Remove`

자동 실행 중에 `show.bat`을 열어도 됩니다. 이때는 녹화기 연결이 하나 더 생기고, 휴대폰 페이지는 자동 실행 쪽이 계속 맡습니다.

**절전 끄기 (꼭 할 것).** PC가 절전 모드에 들어가면 프로그램도 같이 멈춰서 그동안 '확인 불가'로 나옵니다(2026-12-11 시험용 Mac에서 아침 내내 멈춤). 화면은 꺼져도 되고, PC만 잠들지 않으면 됩니다. 같은 관리자 PowerShell에서 실행합니다.

```powershell
powercfg /change standby-timeout-ac 0     # 전원 연결 시 절전 안 함
powercfg /change hibernate-timeout-ac 0   # 전원 연결 시 최대 절전 안 함
```

화면으로 하려면 *설정 → 시스템 → 전원*(Windows 10은 *전원 및 절전*)에서 PC를 절전 모드로 바꾸는 시간을 "안 함"으로 둡니다.

### 7. 휴대폰으로 보기

1. 명령 프롬프트에서 `ipconfig`를 실행해 PC의 *IPv4 주소*(예: `192.168.0.20`)를 확인합니다.
2. 휴대폰을 같은 와이파이에 연결하고 `http://192.168.0.20:8080/`을 엽니다.
3. 홈 화면에 추가해 두면 앱처럼 쓸 수 있습니다.

### 업데이트

- Git으로 받았다면 `git pull`, ZIP으로 받았다면 새 ZIP의 파일을 덮어씁니다. `config.json`은 덮어쓰지 않습니다.
- `requirements.txt`가 바뀌었으면 `setup.bat`을 다시 실행합니다.
- 자동 실행 중이면 *작업 스케줄러*에서 작업을 끝냈다가 다시 실행하거나, PC를 재시작합니다.

## Mac / Linux 설치 (개발·시험용)

Python 3.12가 필요합니다. 아래는 [uv](https://docs.astral.sh/uv/)를 쓰는 방법입니다.

```bash
git clone <이 저장소 주소> people-counter && cd people-counter
uv venv --python 3.12 .venv
VIRTUAL_ENV=.venv uv pip install -r requirements.txt
cp config.example.json config.json      # 녹화기 주소, 아이디, 비밀번호 입력

.venv/bin/python person_counter.py          # 창 없이 세기
.venv/bin/python person_counter.py --show   # 영상 창 (q로 종료)
.venv/bin/python person_counter.py --quiet  # 5초마다 찍는 인원 출력 끄기
```

uv 없이 `python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt`로 설치해도 됩니다.
Mac은 아무것도 안 하면 잠들어 프로그램도 멈춥니다. 오래 켜 둘 때는 `caffeinate -i .venv/bin/python person_counter.py --quiet`로 실행하거나, 이미 돌고 있으면 `caffeinate -i -w <프로그램 PID>`를 따로 띄웁니다(프로그램이 끝나면 같이 끝남).
휴대폰 페이지는 `http://localhost:8080/`, 숫자만 보려면 `curl localhost:8080/count.json`입니다.

## 설정 항목 (`config.json`)

| 항목 | 기본값 | 설명 |
|---|---|---|
| `rtsp_url` | 빈 값 (꼭 입력) | 녹화기 주소 `rtsp://<녹화기 IP>:<RTSP 포트>/<채널>`. 채널은 `live_01`, `live_02` … |
| `rtsp_user`, `rtsp_password` | 빈 값 | 녹화기 로그인 정보 |
| `model` | `yolo11m.pt` | 붐빌 때 가려진 사람을 s보다 잘 잡음. PC가 버거우면 `yolo11s.pt` (약 2배 빠름) |
| `conf` | `0.4` | 사람으로 셀 최소 점수(0~1). 낮추면 더 많이 잡지만 옷·그림자를 잘못 셀 수 있음 |
| `imgsz` | `1920` | 녹화기 화면(1920×1080)을 줄이지 않고 그대로 검사. PC가 버거우면 `960` (약 4배 빠름) |
| `interval` | `5` | 몇 초마다 화면 한 장을 분석할지 |
| `smooth_n` | `12` | 최근 N장을 모음 (5초 간격이면 1분) |
| `smooth_rank` | `3` | 그중 이 순위로 큰 값을 현재 인원으로. 0이면 중앙값 |
| `threads` | `2` | 분석에 쓸 CPU 스레드 수 |
| `web_port` | `8080` | 휴대폰 페이지 포트. `0`이면 끔 |
| `api_url`, `api_token` | 빈 값 | 홈페이지 서버로 숫자를 보낼 주소와 토큰 |
| `post_every` | `15` | 홈페이지 전송 주기(초) |
| `output_json` | `count.json` | 숫자를 쓰는 파일 |
| `log_file` | `logs/person_counter.log` | 기록 파일. 빈 값이면 파일 기록 안 함 |
| `pc_name` | 빈 값 (컴퓨터 이름) | 관계자 화면에 보이는 이 PC 이름. 환경변수 `PC_NAME`으로도 줄 수 있음 |
| `dark_saturation` | `5` | 화면 채도 평균이 이보다 낮으면 흑백(적외선) 화면으로 본다 (밤 실측 0). 흑백이면서 사람도 없을 때만 "불 꺼짐"으로 쉰다 |
| `dark_check_every` | `120` | "불 꺼짐"으로 쉬는 동안에도 이 초마다 사람이 있는지 본다. 3장 연달아 잡히면 흑백이어도 다시 센다 |

`config.json`에 모르는 항목이 있으면 오타를 막기 위해 시작하지 않습니다.
비밀번호와 토큰은 환경변수로 줄 수도 있습니다: `PC_RTSP_URL`, `PC_RTSP_USER`, `PC_RTSP_PASSWORD`, `PC_API_URL`, `PC_API_TOKEN`.

**PC가 버거울 때** (CPU가 계속 100%에 가깝거나 팬이 계속 돌 때): `interval`을 늘리고 → `imgsz`를 `960`으로 → `model`을 `yolo11s.pt`로 바꿉니다. 한 번에 하나씩 바꿔 봅니다.

## 출력 형식

`count.json`과 홈페이지 전송 내용은 같습니다.

```json
{"count": 5, "status": "ok", "reason": null, "since": 1796464400.1, "updated": 1796464411.53}
```

- `status`: `ok`(정상, `count`에 인원), `dark`(불 꺼짐: 흑백 화면이라 세지 않음), `starting`(시작 중), `disconnected`(카메라 문제, `reason`에 원인), `slow`(사람 세기 지연), `stopped`(프로그램 정상 종료: 창 닫기, Ctrl+C, 종료 신호), `error`(시작 실패 `model` / 오류 종료 `crash`). `ok`가 아니면 `count`는 `null`
- `reason`(카메라 문제의 원인): `timeout`·`refused`·`dns`·`unreachable`·`noreply`(녹화기에 닿지 않음), `auth`(비밀번호), `notfound`(채널 주소), `decode`, `dropped`(끊김), `stalled`(영상 멈춤), `blank`(단색 화면), `frozen`(같은 화면 반복). 뜻과 관계자 문구는 `docs/TEST.md` 2-2, 4-2
- `since`: 지금 상태가 시작된 시각, `updated`: 마지막으로 상태를 정한 시각 (유닉스 초)
- 홈페이지로 보낼 때는 여기에 `age`(상태를 몇 초 전에 정했는지), 실행 이름·순번, PC 이름, 진단 정보, 보내기 실패 구간을 덧붙입니다.

## 홈페이지 연동 (Cloudflare Workers + D1)

탁구장 PC에 외부 접속 포트를 열지 않습니다. 대신 PC가 인터넷의 작은 서버(Cloudflare Worker)로 숫자만 보내고, 사람들은 그 서버에서 인원을 봅니다. 받은 숫자는 10분 단위로 모아 D1 데이터베이스에 저장하므로, 나중에 주·월·분기·반기·년 단위로 분석할 수 있습니다.

```
[탁구장 PC] ──15초마다 HTTPS POST (숫자 + 토큰)──▶ [Cloudflare Worker] ──▶ D1 (latest, slots, summary, events, weather)
                                                           ◀── 휴대폰·홈페이지 (/, /stats, /now, /count.json)
```

| 주소 | 누가 | 내용 |
|---|---|---|
| `POST /api/count` | 탁구장 PC만 (`Authorization: Bearer <토큰>`) | 인원 숫자 보내기 |
| `GET /` | 누구나 (회원용) | **첫 화면** (정적 파일): 지금 인원·혼잡도(한산 0~4 / 보통 5~9 / 붐빔 10명~)·평소와 비교·홍제동 날씨 |
| `GET /stats` | 누구나 (회원용) | **통계** (정적 파일): 오늘 흐름·요일×시간대·날씨와 인원. 자동 새로고침 없음 |
| `GET /admin/` | 관계자 (비밀번호) | **점검**(카메라→서버 연결 고리, 원인과 확인할 곳, 진단 정보, 상태 변화 기록) + 기간별(시간~년) 추이와 표(카메라 문제·불 꺼짐 시간). 회원 통계와 겹치는 내용은 없음 |
| `GET /admin/status.json` | 관계자 (비밀번호) | 점검 칸 데이터 |
| `GET /now` | 누구나 | **문장 페이지**: "현재(17:45) 홍제미탁구클럽엔 대략 5명의 회원이 있습니다." + "약 N초 전에 센 숫자". 보고 있는 동안 30초마다 새로고침, 10분 뒤 멈춤. 메신저 미리보기에 문장이 나옴 |
| `GET /now.txt` | 누구나 | 같은 문장, 글자만 |
| `GET /card` | 누구나 | 숫자 카드 (정적 파일 `web/card.html`) |
| `GET /count.json` | 누구나 | `{"count":4,"status":"ok","updated":…,"poll":30,"poll_for":600}`. 다른 사이트 스크립트에서도 읽을 수 있음 (CORS 허용) |
| `GET /now.json` | 누구나 | 지금 상태와 문장, 평소(같은 요일·시간대) 평균 `usual`, 홍제동 날씨 `weather`(날씨 코드와 어제 같은 시각과의 기온 차이 `diff` 포함, 2시간 넘은 것은 빠짐), 오늘이 공휴일이면 `holiday`({day, name}), 새로 받는 주기 `poll`·`poll_for` |
| `GET /public.json` | 누구나 | 오늘 10분 단위, 최근 30일 요일×시간대, 날씨와 인원(`weather`). 서버가 미리 계산해 둔 것 (휴대폰 5분 저장) |
| `GET /admin/stats.json` | 관계자 (비밀번호) | 기간별 평균·최대 인원 (아래 "통계") |
| `GET /healthz` | 누구나 | 서버 상태 확인 |

- 갱신 시각은 서버가 받은 시각으로 기록합니다. 2분 넘게 소식이 없으면 페이지에 "확인 불가"로 나옵니다.
- 토큰이 틀리면 거절하고(401), 인원이 0~200 정수가 아니거나 형식이 틀린 값도 거절합니다(400).
- 문장의 탁구장 이름은 `worker/wrangler.toml`의 `PLACE_NAME`입니다. 측정하지 못할 때 큰 글씨에는 지금 상태만 쓰고, 마지막 상태는 작은 설명에 시각과 함께 덧붙입니다("22:19에는 6명이었어요.", 그날 것만). 숫자는 센 지 60초가 넘으면 숨깁니다. 상황별 회원·관계자 문구는 `docs/TEST.md` 4장에 있습니다.
- 코드는 `worker/src/index.js`, 표 구조는 `worker/schema.sql`(새로 만들 때), 이미 만든 DB의 변경은 `worker/migrations/`(아직 적용하지 않은 파일만 `--remote --file`로 실행), 설정은 `worker/wrangler.toml`입니다. 상태 변화 기록(`events`)은 바뀔 때만 한 줄씩 쓰고 90일 지나면 지웁니다.
- 날씨: 날씨에 따라 오는 사람 수가 다른지 보려고, Worker가 1시간마다(`wrangler.toml` `[triggers]`, 매시 7분) [Open-Meteo](https://open-meteo.com/)(독일 기상청 모델 `icon_seamless`)에서 홍제동 현재 기온·강수량·날씨 코드를 받아 D1 `weather`에 쌓습니다. 키가 필요 없고 비상업 무료이며 출처 표시(CC BY 4.0)가 조건입니다. 회원 첫 화면에 한 줄로 보여 줍니다. 회원 통계의 '날씨와 인원'은 같은 예약 실행이 날짜가 바뀐 뒤 처음 돌 때(보통 0시 7분) 어제까지의 기록 전체로 하루 한 번 계산해 `summary`에 둡니다.

### 무료 한도 (Cloudflare Workers Free)

| 항목 | 무료 한도 (하루, 매일 오전 9시 초기화) | 이 프로그램 |
|---|---|---|
| 요청 | 10만 번 | PC 약 5,800번 + 회원이 앱을 1번 열 때 최대 20번 (페이지·그림 파일은 정적 파일이라 세지 않음) |
| D1 쓰기 | 10만 줄 | 약 1.2만 줄 |
| D1 읽기 | 500만 줄 | 지금 인원 1번에 2줄, 통계 1번에 2줄, 미리 계산 하루 약 11.5만 줄 |

한도를 넘으면 그날 남은 시간 동안 PC 전송도 막힙니다. 그래서 지금 인원은 보고 있는 동안만 30초마다 받고 10분 뒤 멈추며, 통계는 서버가 미리 계산해 두고 열 때 한 번만 받습니다. 회원 100명이 하루 20번씩 열어도 요청 약 47%, D1 읽기 약 6%입니다(계산과 시험 결과는 `docs/TEST.md` 10장).
KV(Workers KV)는 무료 쓰기가 하루 1,000번뿐이라 쓰지 않습니다.

### 서버 배포 (처음 한 번, Mac에서)

Cloudflare 계정(무료)과 Node.js가 필요합니다. 아래는 모두 `worker` 폴더에서 실행합니다.

```bash
cd worker
npm install                                   # 배포 도구(wrangler) 설치
npx wrangler login                            # 브라우저에서 승인 (터미널 앱에서 직접)
npx wrangler d1 create pingpong-count         # 나오는 database_id를 wrangler.toml에 붙여 넣기
npx wrangler d1 execute pingpong-count --remote --file schema.sql   # 표 만들기
npx wrangler secret put API_TOKEN             # 토큰 입력 (아래에서 만든 값)
npx wrangler deploy                           # 배포 → https://pingpong-count.<계정>.workers.dev
```

토큰은 `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`로 만듭니다. 서버 코드를 고친 뒤에는 `npx wrangler deploy`만 다시 실행합니다.
실시간 로그는 `npx wrangler tail`로 봅니다.

**이 Mac에서 시험**: `worker/.dev.vars`에 `API_TOKEN=test-token`을 쓰고
`npx wrangler d1 execute pingpong-count --local --file schema.sql` 후 `npx wrangler dev`를 실행하면 `http://localhost:8787`에서 같은 서버가 돌아갑니다.

### 탁구장 PC 설정

`config.json`에 아래 두 줄을 넣고 프로그램을 다시 시작합니다.

```json
"api_url": "https://pingpong-count.<계정>.workers.dev/api/count",
"api_token": "<토큰>"
```

상태가 바뀌면(연결, 끊김) 바로, 그 밖에는 `post_every`(15초)마다 보냅니다. 전송에 실패하면 로그에 `전송 실패`가 남고 다음 주기에 다시 보냅니다.

### 통계 (`/admin/stats.json`, 관계자만)

공휴일 표시(첫 화면 "성탄절 · 공휴일")는 공공데이터포털 '한국천문연구원_특일 정보' 인증키를 씁니다. `cd worker && npx wrangler secret put HOLIDAY_KEY`로 일반 인증키(Decoding)를 넣고, 키 사용 기간이 끝나는 날을 `wrangler.toml`의 `HOLIDAY_KEY_UNTIL`에 적습니다(지금 2028-12-26). 끝나기 60일 전부터 관계자 점검 칸에 알림이 나옵니다. 키가 없거나 받지 못해도 회원 화면은 공휴일 표시만 빠집니다.

관계자 비밀번호는 Worker secret으로 둡니다. 터미널에서 `cd worker && npx wrangler secret put ADMIN_PASSWORD`. 브라우저가 묻는 아이디는 아무거나, 비밀번호만 맞으면 됩니다.

`/admin/stats.json?unit=<단위>&from=YYYY-MM-DD&to=YYYY-MM-DD` (날짜는 한국 날짜, 생략하면 최근 90일)

| unit | 묶는 기준 | key 예시 |
|---|---|---|
| `hour` | 시간 | `2026-12-06 17:00` |
| `day` | 날짜 | `2026-12-06` |
| `week` | 주 (월요일 날짜) | `2026-11-30` |
| `month` / `quarter` / `half` / `year` | 월 / 분기 / 반기 / 년 | `2026-12` / `2026-Q4` / `2026-H2` / `2026` |
| `weekday_hour` | 요일(0=일요일) × 시간 | `6 19` (토요일 19시) |
| `hour_of_day` / `weekday` | 기간 전체의 시간대 / 요일 | `19` / `6` |

각 줄: `avg`(평균 인원), `max`(최대), `minutes`(데이터가 있던 시간, 분), `down`(카메라 끊김 보고 수).
PC가 꺼져 있던 시간은 기록이 없으므로 평균에 0명으로 섞이지 않습니다.

예: `https://pingpong-count.<계정>.workers.dev/admin/stats.json?unit=weekday_hour&from=2027-01-01` → 요일·시간대별로 언제 붐비는지

### 홈페이지에 보여 주기

1. **링크**: "지금 탁구장 인원 보기" 버튼으로 `https://pingpong-count.hongjeme.workers.dev`를 엽니다 (회원용 대시보드).
2. **끼워 넣기**: `<iframe src="https://pingpong-count.<계정>.workers.dev" width="360" height="260" style="border:0"></iframe>`
3. **숫자만**: 홈페이지 스크립트에서 `fetch(".../count.json")`으로 읽어 원하는 모양으로 표시합니다. `updated`가 2분보다 오래됐으면 "확인 불가"로 보여 줍니다.

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| `config.json의 rtsp_url에 녹화기 주소를 적으세요` | `config.json`의 `rtsp_url`이 비어 있거나 예시(`<녹화기 IP>`) 그대로임 |
| `연결 실패. 10초 후 재시도`가 반복됨 | VLC로 같은 주소가 열리는지, 녹화기 IP가 바뀌지 않았는지 |
| `401 Unauthorized` | `config.json`의 `rtsp_user`, `rtsp_password` |
| `404 Stream Not Found` | 채널 이름(`live_04` 등) |
| `config.json에 모르는 항목` | 항목 이름 오타 |
| 휴대폰 페이지가 안 열림 | 같은 와이파이인지, PC IP가 맞는지, 자동 실행 등록(방화벽 규칙)을 했는지 |
| 사람 수가 자주 틀림 | `show.bat`으로 녹색 상자를 보며 `conf`를 조정 |
| 10~20분마다 `영상 끊김 (15초 동안 새 장면 없음)`과 `사람 세기가 …초 넘게 멈춰 있습니다`가 같이 나옴 | PC가 절전 모드에 들어갔다 잠깐씩 깨는 것. 절전 끄기(6단계) |
| `hevc ... Error` 같은 메시지 | 연결 직후 잠깐 나오는 영상 해석 메시지로, 무시해도 됩니다 |

## 알려진 한계

- 카메라가 한 대라 정수기·테이블 뒤에 가려진 사람이나 겹쳐 선 사람은 덜 셀 수 있습니다 (붐빌 때 1~2명).
- 오른쪽 끝 테이블 안쪽 자리는 앞사람과 화면 가장자리에 가려 거의 보이지 않아, 그 자리에 앉은 사람은 세지 못할 수 있습니다.
- 허리를 깊이 숙인 사람을 놓치거나, 걸어 둔 옷을 사람으로 잘못 셀 때가 있습니다. 한두 장만 잘못 잡힌 값은 걸러집니다.
- 출입 누적 인원은 세지 않습니다. 지금 화면에 있는 사람 수만 셉니다.

## 보안·운영 주의

- `config.json`에는 녹화기 비밀번호가 들어갑니다. 공유하거나 저장소에 올리지 않습니다 (`.gitignore`에 들어 있음).
- 녹화기가 공인 IP를 직접 받고 있으면 RTSP 포트가 인터넷에 노출되어 있을 수 있습니다. 운영자나 통신사에 외부 접근 차단을 권합니다. 이 프로그램은 같은 망에서 접속하므로 차단해도 동작합니다.
- 녹화기 주소가 자동 IP라 바뀔 수 있습니다. 바뀌면 `config.json`의 `rtsp_url`만 고치면 됩니다. 고정 IP 설정을 운영자와 상의하세요.
- 영상은 저장하지 않지만, 어떤 용도로 쓰는지 탁구장 운영자에게 알려 두세요.

## 라이선스 참고

YOLO11(Ultralytics)은 AGPL-3.0 라이선스입니다. 재능 기부로 설치해 쓰는 데는 문제없지만, 수정한 프로그램을 다른 사람에게 배포하거나 서비스로 제공할 때는 AGPL 조건(소스 공개)을 따라야 합니다.
