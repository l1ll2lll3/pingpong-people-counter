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
4. 최근 10장(`smooth_n`, 약 50초)의 **중앙값**을 현재 인원으로 씁니다. 순간적으로 가려지거나 잘못 잡힌 값이 걸러집니다.
5. 숫자를 `count.json`에 쓰고, 휴대폰 페이지와 홈페이지로 내보냅니다. 연결이 끊기면 "확인 불가"로 표시합니다.

## 파일

| 파일 | 내용 |
|---|---|
| `person_counter.py` | 본 프로그램 (한 파일) |
| `requirements.txt` | 필요한 Python 패키지 목록 |
| `config.example.json` | 설정 예시. `config.json`으로 복사해서 고쳐 씀 |
| `web/index.html` | 휴대폰 페이지 (5초마다 갱신, 2분 넘게 갱신 없으면 "확인 불가") |
| `setup.bat` | Windows 설치 (가상환경 만들기, 패키지 설치, `config.json` 만들기) |
| `run.bat` | Windows에서 창 없이 실행 |
| `show.bat` | Windows에서 영상 창을 띄워 실행 (녹색 상자, 시각, 현재 인원) |
| `install_task.ps1` | 부팅 시 자동 실행 등록 (작업 스케줄러) |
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
| `smooth_n` | `10` | 최근 N장의 중앙값을 현재 인원으로 (5초 간격이면 약 50초) |
| `threads` | `2` | 분석에 쓸 CPU 스레드 수 |
| `web_port` | `8080` | 휴대폰 페이지 포트. `0`이면 끔 |
| `api_url`, `api_token` | 빈 값 | 홈페이지 서버로 숫자를 보낼 주소와 토큰 |
| `post_every` | `15` | 홈페이지 전송 주기(초) |
| `output_json` | `count.json` | 숫자를 쓰는 파일 |
| `log_file` | `logs/person_counter.log` | 기록 파일. 빈 값이면 파일 기록 안 함 |

`config.json`에 모르는 항목이 있으면 오타를 막기 위해 시작하지 않습니다.
비밀번호와 토큰은 환경변수로 줄 수도 있습니다: `PC_RTSP_URL`, `PC_RTSP_USER`, `PC_RTSP_PASSWORD`, `PC_API_URL`, `PC_API_TOKEN`.

**PC가 버거울 때** (CPU가 계속 100%에 가깝거나 팬이 계속 돌 때): `interval`을 늘리고 → `imgsz`를 `960`으로 → `model`을 `yolo11s.pt`로 바꿉니다. 한 번에 하나씩 바꿔 봅니다.

## 출력 형식

`count.json`과 홈페이지 전송 내용은 같습니다.

```json
{"count": 5, "status": "ok", "updated": 1796464411.53}
```

- `status`: `ok`(정상), `disconnected`(녹화기 연결 끊김, `count`는 `null`), `starting`(시작 중)
- `updated`: 유닉스 시각(초)

## 홈페이지 연동

탁구장 PC에 외부 접속 포트를 열지 않습니다. 대신 PC가 홈페이지 서버로 숫자만 보냅니다.

- `api_url`을 채우면 `post_every`초마다 위 JSON을 `POST`로 보냅니다. 연결이 끊기면 주기와 관계없이 바로 보냅니다.
- `api_token`이 있으면 `Authorization: Bearer <토큰>` 헤더를 붙입니다.
- 받는 쪽은 마지막으로 받은 JSON을 저장해 두고 같은 형식으로 내보내면 됩니다. 그러면 `web/index.html`을 그대로 쓸 수 있습니다 (파일 안의 `SRC` 주소만 수정).
- 받는 쪽 구현은 홈페이지 종류(워드프레스, 직접 만든 서버, 외부 서비스)에 따라 다르며, 아직 만들지 않았습니다.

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
| `hevc ... Error` 같은 메시지 | 연결 직후 잠깐 나오는 영상 해석 메시지로, 무시해도 됩니다 |

## 알려진 한계

- 카메라가 한 대라 정수기·테이블 뒤에 가려진 사람이나 겹쳐 선 사람은 덜 셀 수 있습니다 (붐빌 때 1~2명).
- 허리를 깊이 숙인 사람을 놓치거나, 걸어 둔 옷을 사람으로 잘못 셀 때가 있습니다. 중앙값이 대부분 걸러 줍니다.
- 출입 누적 인원은 세지 않습니다. 지금 화면에 있는 사람 수만 셉니다.

## 보안·운영 주의

- `config.json`에는 녹화기 비밀번호가 들어갑니다. 공유하거나 저장소에 올리지 않습니다 (`.gitignore`에 들어 있음).
- 녹화기가 공인 IP를 직접 받고 있으면 RTSP 포트가 인터넷에 노출되어 있을 수 있습니다. 운영자나 통신사에 외부 접근 차단을 권합니다. 이 프로그램은 같은 망에서 접속하므로 차단해도 동작합니다.
- 녹화기 주소가 자동 IP라 바뀔 수 있습니다. 바뀌면 `config.json`의 `rtsp_url`만 고치면 됩니다. 고정 IP 설정을 운영자와 상의하세요.
- 영상은 저장하지 않지만, 어떤 용도로 쓰는지 탁구장 운영자에게 알려 두세요.

## 라이선스 참고

YOLO11(Ultralytics)은 AGPL-3.0 라이선스입니다. 재능 기부로 설치해 쓰는 데는 문제없지만, 수정한 프로그램을 다른 사람에게 배포하거나 서비스로 제공할 때는 AGPL 조건(소스 공개)을 따라야 합니다.
