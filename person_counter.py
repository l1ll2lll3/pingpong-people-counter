"""
탁구장 현재 인원 세기 (RTSP + YOLO)

녹화기 RTSP 영상에서 interval초마다 그림 한 장을 꺼내 YOLO로 사람 수를 세고,
최근 smooth_n장 중 smooth_rank번째로 큰 값을 '현재 인원'으로 count.json에 쓴다. 영상/프레임은 저장하지 않는다.
불이 꺼져 화면이 흑백(적외선)이면 세지 않고 '불 꺼짐'으로, 영상을 못 받으면 원인과 함께 알린다.
자세한 설명은 docs/TUTORIAL.md, 고장 상황과 안내 문구는 docs/TEST.md.

설정: DEFAULTS → config.json → 환경변수(PC_RTSP_URL, PC_RTSP_USER, PC_RTSP_PASSWORD, PC_API_URL,
      PC_API_TOKEN, PC_NAME) 순서로 덮어씀
실행: python person_counter.py          창 없이 숫자만 셈 (자동 실행용)
      python person_counter.py --show   영상 창을 띄워 녹색 상자·시각·인원을 함께 보여 줌 (q로 종료)
      --quiet: 분석할 때마다 콘솔에 찍는 인원 출력 끄기
"""
import os

# RTSP를 TCP로 받기 (UDP보다 끊김/깨짐이 적음). cv2 import 전에 설정해야 효과가 있음.
# timeout(마이크로초): 연결은 살아 있는데 데이터가 안 오면 5초 뒤 grab()이 실패하게 한다.
# 이게 없으면 grab()이 끝없이 기다려 다시 연결도 못 한다 (2026-12-06 B6 시험: 150초 넘게 멈춤,
# OpenCV의 CAP_PROP_READ_TIMEOUT_MSEC는 이 경우 효과 없음).
os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp|timeout;5000000")
os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")  # 의미 없는 경고 줄이기

import argparse
import base64
import hashlib
import json
import logging
import queue
import re
import secrets
import socket
import statistics
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import quote, unquote, urlsplit
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from logging.handlers import RotatingFileHandler
from pathlib import Path

# 작업 스케줄러는 C:\Windows\System32에서 실행하므로, 모든 상대경로를 이 폴더 기준으로 맞춘다.
BASE = Path(__file__).resolve().parent
os.chdir(BASE)

DEFAULTS = {
    "rtsp_url": "",           # 녹화기 주소: config.json에 적는다 (rtsp://<IP>:<포트>/live_04)
    "rtsp_user": "",          # 녹화기가 로그인을 요구하면 (보통 admin)
    "rtsp_password": "",      # 가능하면 환경변수 PC_RTSP_PASSWORD로
    "model": "yolo11m.pt",   # 붐빌 때 s보다 정확 (실측, 사용자 결정). PC가 버거우면 yolo11s.pt
    "interval": 5.0,          # 몇 초마다 한 번 분석할지 (원본 크기 검사가 느려서 5초, 사용자 결정)
    "conf": 0.4,              # 낮추면 더 많이 잡지만 오검출 증가
    "imgsz": 1920,            # 원본(1920x1080) 그대로 검사 (사용자 결정). 느리면 960
    "smooth_n": 12,           # 최근 N회 값을 모아 (5초 간격이면 1분, 사용자 결정 2026-12-07)
    "smooth_rank": 3,         # 그중 이 순위로 큰 값을 현재 인원으로 (3 = 10장 중 3장 이상 보이면 셈,
                              # 잘못 잡힌 1~2장은 무시. 들락날락하는 코치 때문에 중앙값에서 바꿈, 2026-12-07 사용자 결정)
                              # 0이면 중앙값
    "threads": 2,             # 추론에 쓸 CPU 스레드 수 (탁구장 PC 부담 제한)
    "output_json": "count.json",
    "api_url": "",            # 홈페이지 서버 주소. 비우면 전송 안 함
    "api_token": "",          # 가능하면 환경변수 PC_API_TOKEN으로
    "post_every": 15,         # 전송 주기(초)
    "web_port": 8080,         # 같은 와이파이의 휴대폰용 페이지. 0이면 끔
    "log_file": "logs/person_counter.log",
    "pc_name": "",            # 관계자 화면에 보이는 이 PC 이름. 비우면 컴퓨터 이름
    # 확대 검사할 영역 [x1, y1, x2, y2] (원본 1920x1080 기준 화소). 전체 화면 검사에서 작게 나와 놓치는 곳을
    # 잘라 zoom_imgsz로 키워 다시 센다. 영역 안 사람은 확대 결과로 바꿔 센다 (2026-12-07 사용자 요청·실측:
    # 오른쪽 위 안쪽 테이블은 전체 검사에서 3명을 놓쳤고 확대하면 잡힘). 빈 목록이면 확대 안 함.
    "zoom_regions": [[1440, 0, 1920, 450]],     # 오른쪽 위 끝 (멀리 있어 작게 나오는 안쪽 테이블, 사용자 지정)
    "zoom_imgsz": 960,
    "compare_log": "",        # 비교 시험용: 파일 경로를 주면 매 분석마다 '시각,이번 장,중앙값,세 번째로 큰 값' 기록
    "dark_saturation": 5,     # 화면 채도 평균이 이보다 낮으면 흑백(적외선) 화면 (2026-12-06 밤 실측 0)
    "dark_check_every": 120,  # 흑백이라 쉬는 동안에도 이 초마다 사람이 있는지 본다 (2026-12-10 사용자 결정 2분)
}
VERSION = "2026.12.10"

# 시험용 (환경변수로만 켠다. 평소에는 쓰지 않음)
#   PC_TEST_SLOW=초      사람 세기 한 번마다 이만큼 더 걸리게 (분석 지연 시험)
#   PC_TEST_CRASH=회     이 횟수만큼 센 뒤 오류를 일으킴 (오류 종료 시험)
#   rtsp_url에 rtsp:// 대신 영상 파일 경로를 주면 그 파일을 실제 속도로 반복 재생 (합성 영상 시험)
ENV_KEYS = {"rtsp_url": "PC_RTSP_URL", "rtsp_user": "PC_RTSP_USER", "rtsp_password": "PC_RTSP_PASSWORD",
            "api_url": "PC_API_URL", "api_token": "PC_API_TOKEN"}

log = logging.getLogger("counter")
tick = logging.getLogger("counter.tick")  # 매 분석 결과 (콘솔 전용)


def load_config():
    cfg = dict(DEFAULTS)
    path = BASE / "config.json"
    if path.exists():
        with open(path, encoding="utf-8-sig") as f:  # 메모장 저장(BOM) 대응
            user = json.load(f)
        unknown = set(user) - set(DEFAULTS)
        if unknown:
            raise SystemExit(f"config.json에 모르는 항목: {', '.join(sorted(unknown))}")
        cfg.update(user)
    for key, env in ENV_KEYS.items():
        if os.environ.get(env):
            cfg[key] = os.environ[env]
    for key, env in (("pc_name", "PC_NAME"),):
        if os.environ.get(env):
            cfg[key] = os.environ[env]
    url = cfg["rtsp_url"].strip()
    if not url or "<" in url:   # 비어 있거나 예시 주소 그대로
        raise SystemExit("config.json의 rtsp_url에 녹화기 주소를 적으세요. 예: rtsp://192.168.0.10:554/live_04")
    cfg["rtsp_url"] = url
    return cfg


def setup_logging(cfg, quiet):
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    console = logging.StreamHandler()
    console.setFormatter(fmt)
    log.setLevel(logging.INFO)
    log.addHandler(console)
    if cfg["log_file"]:
        p = Path(cfg["log_file"])
        p.parent.mkdir(parents=True, exist_ok=True)
        fh = RotatingFileHandler(p, maxBytes=1_000_000, backupCount=3, encoding="utf-8")
        fh.setFormatter(fmt)
        log.addHandler(fh)
    # 매초 출력은 파일에 남기지 않는다 (콘솔에만)
    tick.propagate = False
    tick.setLevel(logging.WARNING if quiet else logging.INFO)
    tick.addHandler(console)


def build_url(cfg):
    """아이디/비밀번호를 주소에 넣는다. 특수문자(@, : 등)가 있어도 깨지지 않게 인코딩."""
    url = cfg["rtsp_url"]
    if cfg["rtsp_user"] and "://" in url and "@" not in url:
        scheme, rest = url.split("://", 1)
        cred = quote(cfg["rtsp_user"], safe="")
        if cfg["rtsp_password"]:
            cred += ":" + quote(cfg["rtsp_password"], safe="")
        url = f"{scheme}://{cred}@{rest}"
    return url


def mask_url(url):
    """로그에 RTSP 비밀번호가 찍히지 않게 가린다."""
    if "@" in url and "://" in url:
        scheme, rest = url.split("://", 1)
        return f"{scheme}://***@{rest.rsplit('@', 1)[1]}"
    return url


class State:
    """count.json에 쓰는 내용. 웹서버 스레드도 같이 읽는다."""

    def __init__(self, path):
        self.path = Path(path) if path else None
        self.lock = threading.Lock()
        now = time.time()
        self.data = {"count": None, "status": "starting", "reason": None, "since": now, "updated": now}

    def set(self, count, status, reason=None):
        """status: ok(숫자) / dark(불 꺼짐) / starting / disconnected(카메라 문제, reason에 원인) / stopped / error"""
        with self.lock:
            now = time.time()
            same = (self.data["status"], self.data.get("reason")) == (status, reason)
            since = self.data["since"] if same else now
            self.data = {"count": count, "status": status, "reason": reason, "since": since, "updated": now}
            body = json.dumps(self.data)
        if self.path:
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(body, encoding="utf-8")
            os.replace(tmp, self.path)  # 쓰는 도중 읽혀도 깨지지 않게

    def json_bytes(self):
        with self.lock:
            return json.dumps(self.data).encode()


def send_fail_reason(e):
    """보내기 실패 이유를 짧은 코드로: http401, http403, http429, http500, timeout, network"""
    if isinstance(e, urllib.error.HTTPError):
        return f"http{e.code}"
    r = getattr(e, "reason", e)
    if isinstance(r, (socket.timeout, TimeoutError)) or isinstance(e, (socket.timeout, TimeoutError)):
        return "timeout"
    return "network"


class Poster:
    """숫자와 상태를 홈페이지 서버로 보낸다. 네트워크가 느려도 분석 루프를 막지 않도록 별도 스레드.

    - 보낼 때마다 순번(seq)을 붙인다. 서버는 같은 실행(run)에서 순번이 거꾸로 온 것을 버린다
      (종료 직전 늦게 도착한 옛 상태가 '측정 안 함'을 덮지 않게).
    - 보내기에 실패하면 실패 구간(언제부터, 몇 번, 이유)을 기억했다가, 다시 성공할 때 함께 보낸다.
      그래야 서버가 '소식 없음' 구간이 PC 인터넷 문제였는지 PC 꺼짐이었는지 나중에 알 수 있다.
    """

    def __init__(self, url, token, extra):
        self.url, self.token, self.extra = url, token, extra   # extra: 보낼 때마다 덧붙일 내용을 만드는 함수
        self.q = queue.Queue(maxsize=1)
        self.lock = threading.Lock()
        self.seq = 0
        self.closed = False
        self.fail_since = None   # 실패가 시작된 시각 (time.time)
        self.fail_n = 0
        self.fail_why = ""
        self.fail_whys = set()   # 이번 실패 구간에 나온 이유들
        self.fail_total = 0
        self.last_log = 0.0
        threading.Thread(target=self._run, daemon=True).start()

    def send(self, payload):
        if self.closed:
            return
        try:
            self.q.get_nowait()  # 밀린 값은 버리고 최신 값만
        except queue.Empty:
            pass
        self.q.put_nowait(payload)

    def _post(self, payload, timeout):
        with self.lock:
            self.seq += 1
            body = dict(payload, seq=self.seq, **self.extra())
            if self.fail_since is not None:   # 지금까지 실패하던 구간 (성공하면 서버가 기록)
                body["failing"] = {"ago": round(time.time() - self.fail_since), "n": self.fail_n, "why": self.fail_why,
                                   "whys": sorted(self.fail_whys)[:8]}
        req = urllib.request.Request(self.url, data=json.dumps(body).encode(), method="POST")
        req.add_header("Content-Type", "application/json")
        # Cloudflare는 기본 이름표(Python-urllib)를 봇으로 보고 403(error 1010)으로 막는다
        req.add_header("User-Agent", "PingPongPeopleCounter/1.0")
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                r.read()
        except Exception as e:
            why = send_fail_reason(e)
            with self.lock:
                first = self.fail_since is None
                if first:
                    self.fail_since = time.time()
                changed = why != self.fail_why
                self.fail_n += 1
                self.fail_total += 1
                self.fail_why = why
                self.fail_whys.add(why)
            # 오래 끊기면 15초마다 로그가 쌓이므로: 처음, 이유가 바뀔 때, 그 밖에는 10분마다
            if first or changed or time.time() - self.last_log > 600:
                log.warning("서버로 보내기 실패 (%s): %s", why, e)
                self.last_log = time.time()
            return False
        with self.lock:
            if self.fail_since is not None:
                log.info("서버로 보내기 다시 성공 (%d초 동안 %d번 실패, 마지막 이유 %s)",
                         time.time() - self.fail_since, self.fail_n, self.fail_why)
            self.fail_since, self.fail_n, self.fail_why = None, 0, ""
            self.fail_whys = set()
        return True

    def send_now(self, payload, timeout=3):
        """프로그램을 끝낼 때: 대기 중인 값은 버리고 이것만 바로 보낸다 (최대 timeout초)."""
        self.closed = True
        try:
            self.q.get_nowait()
        except queue.Empty:
            pass
        return self._post(payload, timeout)

    def _run(self):
        while True:
            payload = self.q.get()
            if not self.closed:
                self._post(payload, 10)


def start_web(port, state):
    """숫자 카드(web/card.html)와 count.json 두 개만 내보내는 작은 서버 (폴더 목록 노출 없음).
    같은 와이파이의 휴대폰·태블릿용. Cloudflare를 거치지 않으므로 무료 한도와 상관없이 계속 새로 받는다."""
    page = (BASE / "web" / "card.html").read_bytes()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                body, ctype = page, "text/html; charset=utf-8"
            elif path == "/count.json":
                body, ctype = state.json_bytes(), "application/json"
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    try:
        srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    except OSError as e:
        # 자동 실행 중인 프로그램이 이미 포트를 쓰는 경우 등: 휴대폰 페이지 없이 계속 센다
        log.warning("휴대폰 페이지를 열 수 없음 (포트 %d: %s). 페이지 없이 계속합니다", port, e)
        return
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log.info("휴대폰 페이지: http://<이 PC의 IP>:%d/", port)


def _rtsp_ask(sock, uri, cseq, auth=None):
    """RTSP DESCRIBE 한 번 (같은 연결에서: LIVE555 녹화기는 인증 질문(nonce)을 연결마다 기억한다).
    (응답 코드, 머리글 dict)를 돌려준다. 응답이 없으면 (None, {})."""
    req = f"DESCRIBE {uri} RTSP/1.0\r\nCSeq: {cseq}\r\nAccept: application/sdp\r\nUser-Agent: PingPongPeopleCounter\r\n"
    if auth:
        req += f"Authorization: {auth}\r\n"
    sock.sendall((req + "\r\n").encode())
    data = b""
    try:
        while b"\r\n\r\n" not in data and len(data) < 16384:
            chunk = sock.recv(4096)
            if not chunk:
                break
            data += chunk
    except OSError:
        pass
    head, _, body = data.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    m = re.match(r"RTSP/\d\.\d (\d{3})", lines[0])
    if not m:
        return None, {}
    headers = {}
    for line in lines[1:]:
        k, _, v = line.partition(":")
        headers.setdefault(k.strip().lower(), []).append(v.strip())
    # 본문(있으면)을 마저 읽어 다음 질문과 섞이지 않게
    need = int((headers.get("content-length") or ["0"])[0] or 0) - len(body)
    try:
        while need > 0:
            chunk = sock.recv(min(need, 4096))
            if not chunk:
                break
            need -= len(chunk)
    except OSError:
        pass
    return int(m.group(1)), headers


def _rtsp_auth(challenges, user, pw, uri):
    """401 응답의 WWW-Authenticate에 맞춰 Authorization 값을 만든다 (Digest 우선, 없으면 Basic)."""
    md5 = lambda x: hashlib.md5(x.encode()).hexdigest()
    for c in challenges:
        if c.lower().startswith("digest"):
            p = dict(re.findall(r'(\w+)="?([^",]*)"?', c[6:]))
            realm, nonce = p.get("realm", ""), p.get("nonce", "")
            ha1, ha2 = md5(f"{user}:{realm}:{pw}"), md5(f"DESCRIBE:{uri}")
            out = f'Digest username="{user}", realm="{realm}", nonce="{nonce}", uri="{uri}"'
            if "auth" in p.get("qop", "").split(","):
                cnonce, nc = secrets.token_hex(8), "00000001"
                out += f', qop=auth, nc={nc}, cnonce="{cnonce}", response="{md5(f"{ha1}:{nonce}:{nc}:{cnonce}:auth:{ha2}")}"'
            else:
                out += f', response="{md5(f"{ha1}:{nonce}:{ha2}")}"'
            if "opaque" in p:
                out += f', opaque="{p["opaque"]}"'
            return out
    return "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()


def probe_rtsp(url, timeout=5):
    """영상 열기에 실패했을 때 원인을 알아낸다. 녹화기에 RTSP 질문(DESCRIBE)을 직접 보내 응답으로 가린다.

    timeout     녹화기가 응답 없음 (녹화기 꺼짐, 탁구장 인터넷 끊김, 녹화기 공인 IP 바뀜)
    unreachable 이 PC에서 그 주소로 갈 길이 없음 (PC 인터넷 끊김 등)
    dns         주소 이름을 찾을 수 없음
    refused     녹화기에는 닿지만 그 포트가 닫혀 있음 (RTSP 포트 바뀜)
    noreply     접속은 되지만 RTSP 응답이 없음
    auth        아이디·비밀번호가 맞지 않음 (401)
    notfound    채널 주소가 틀림 (404)
    rtspNNN     그 밖의 RTSP 오류 코드
    decode      녹화기는 정상(200)인데 영상 열기만 실패
    """
    if not url.lower().startswith("rtsp://"):
        return "file"   # 시험용 영상 파일
    u = urlsplit(url)
    host, port = u.hostname, u.port or 554
    user, pw = unquote(u.username or ""), unquote(u.password or "")
    uri = f"rtsp://{host}:{port}{u.path or '/'}"   # 인증 정보를 뺀 주소
    try:
        with socket.create_connection((host, port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            code, headers = _rtsp_ask(sock, uri, 1)
            if code == 401 and user:
                code, headers = _rtsp_ask(sock, uri, 2, _rtsp_auth(headers.get("www-authenticate", []), user, pw, uri))
    except socket.gaierror:
        return "dns"
    except (socket.timeout, TimeoutError):
        return "timeout"
    except ConnectionRefusedError:
        return "refused"
    except OSError:
        return "unreachable"
    if code is None:
        return "noreply"
    return {200: "decode", 401: "auth", 404: "notfound"}.get(code, f"rtsp{code}")


def open_stream(url):
    import cv2
    params = []
    # OpenCV 4.6+ : 연결/읽기가 멈춰도 영원히 기다리지 않게
    if hasattr(cv2, "CAP_PROP_OPEN_TIMEOUT_MSEC"):
        params = [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 15000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 10000]
    cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG, params)
    return cap if cap.isOpened() else None


class FrameReader(threading.Thread):
    """녹화기 영상을 계속 받는 전용 스레드. 연결이 끊기면 다시 연결한다.

    분석하는 동안 받기를 멈추면 녹화기가 연결을 끊는다 (2026-12-06 실측: 한 장 분석에 2~3초
    걸리는 동안 grab()을 안 했더니 2장 뒤 끊김, 받기를 분리하니 끊김 0회). 그래서 받기(grab)는
    여기서 쉬지 않고 하고, 이미지 변환(retrieve)은 분석 쪽이 get()으로 요청할 때만 한다.
    keep_latest=True(영상 창을 띄울 때)이면 모든 장면을 이미지로 바꿔 latest()로 내준다.
    """

    def __init__(self, url, keep_latest=False):
        super().__init__(daemon=True)
        self.url = url
        self.keep_latest = keep_latest
        self.is_file = not url.lower().startswith("rtsp://")   # 시험용 영상 파일
        self.connected = False
        self.reason = "connecting"   # 연결되지 않은 이유 (probe_rtsp 코드, stalled, dropped)
        self.fps = 0.0               # 실제로 받은 장면 수/초 (진단용)
        self.stop = threading.Event()
        self._want = threading.Event()
        self._ready = threading.Event()
        self._frame = None
        self._latest = None

    def latest(self):
        """창에 보여 줄 가장 최근 장면 (keep_latest일 때만). 연결이 끊겼으면 None."""
        return self._latest if self.connected else None

    def get(self, timeout=5.0):
        """가장 최근 프레임 한 장. 연결이 안 됐거나 timeout 안에 못 받으면 None."""
        if not self.connected:
            return None
        self._ready.clear()
        self._want.set()
        if not self._ready.wait(timeout):
            self._want.clear()
            return None
        return self._frame

    def run(self):
        import cv2
        while not self.stop.is_set():
            log.info("RTSP 연결 중: %s", mask_url(self.url))
            cap = open_stream(self.url)
            if cap is None:
                reason = probe_rtsp(self.url)
                if reason != self.reason:
                    log.warning("연결 실패 (원인: %s). 10초마다 다시 시도합니다", reason)
                self.reason = reason
                self.stop.wait(10)
                continue
            src_fps = cap.get(cv2.CAP_PROP_FPS) or 10
            log.info("연결됨 (%dx%d, %.0ffps)", cap.get(cv2.CAP_PROP_FRAME_WIDTH),
                     cap.get(cv2.CAP_PROP_FRAME_HEIGHT), src_fps)
            self.connected = True
            self.reason = None
            fail = 0
            last_ok = time.time()
            n, n_t = 0, time.time()
            while not self.stop.is_set():
                if self.is_file:   # 시험용 파일: 실제 속도로, 끝나면 처음부터
                    time.sleep(1 / src_fps)
                    if not cap.grab():
                        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                        continue
                elif not cap.grab():
                    fail += 1
                    # 바로 실패하는 경우(연결 끊김)는 횟수로, 응답 없이 멈춘 경우는
                    # grab() 한 번이 읽기 제한시간만큼 걸리므로 시간으로 판단한다.
                    if fail > 30 or time.time() - last_ok > 15:
                        self.reason = "stalled" if time.time() - last_ok > 15 else "dropped"
                        log.warning("영상 끊김 (%s)", "15초 동안 새 장면 없음" if self.reason == "stalled" else "연결 끊김")
                        break
                    time.sleep(0.1)
                    continue
                fail = 0
                last_ok = time.time()
                n += 1
                if last_ok - n_t >= 10:
                    self.fps, n, n_t = n / (last_ok - n_t), 0, last_ok
                if self.keep_latest or self._want.is_set():
                    ok, frame = cap.retrieve()
                    if ok and frame is not None:
                        self._latest = frame
                        if self._want.is_set():
                            self._frame = frame
                            self._want.clear()
                            self._ready.set()
            self.connected = False
            self._latest = None
            cap.release()
            self.stop.wait(5)


# 화면 글씨용 한글 글꼴 (Windows → Mac → Linux 순서로 찾음)
FONT_CANDIDATES = [
    "C:/Windows/Fonts/malgunbd.ttf", "C:/Windows/Fonts/malgun.ttf",
    "/System/Library/Fonts/AppleSDGothicNeo.ttc",
    "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
]


def load_font(size):
    from PIL import ImageFont
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return None


SHOW_MAX_W, SHOW_MAX_H = 1280, 720   # 영상 창 최대 크기 (원본 비율 유지)


def _overlap(p, q):
    """두 상자가 겹친 넓이 / 작은 상자 넓이 (0~1)"""
    ix = min(p[2], q[2]) - max(p[0], q[0])
    iy = min(p[3], q[3]) - max(p[1], q[1])
    small = min((p[2] - p[0]) * (p[3] - p[1]), (q[2] - q[0]) * (q[3] - q[1]))
    return ix * iy / small if ix > 0 and iy > 0 and small > 0 else 0.0


def _inside(b, reg):
    """상자 b가 영역 reg 안에 들어간 비율 (0~1)"""
    ix = min(b[2], reg[2]) - max(b[0], reg[0])
    iy = min(b[3], reg[3]) - max(b[1], reg[1])
    area = (b[2] - b[0]) * (b[3] - b[1])
    return ix * iy / area if ix > 0 and iy > 0 and area > 0 else 0.0


def detect_people(model, frame, kw, regions, zoom_sz):
    """사람 상자 목록 [x1, y1, x2, y2]. 전체 화면을 한 번 세고, 확대 영역마다 잘라 키워 다시 센다.
    - 거의(80% 넘게) 영역 안에 있는 전체 검사 상자는, 확대 결과에 같은 사람이 있으면 확대 결과로 바꾼다
      (겹쳐 앉은 사람을 전체 검사가 한 상자로 묶어도 확대하면 나뉨). 확대에서 못 찾으면 그대로 둔다.
    - 확대 상자가 이미 센 상자와 절반 넘게 겹치면 같은 사람으로 보고 더하지 않는다
      (영역 경계에 잘려 걸친 사람이 두 번 세지지 않게)."""
    r = model.predict(frame, **kw)[0]
    boxes = r.boxes.xyxy.tolist()
    h, w = frame.shape[:2]
    for x1, y1, x2, y2 in regions:
        x1, y1, x2, y2 = max(0, int(x1)), max(0, int(y1)), min(w, int(x2)), min(h, int(y2))
        if x2 - x1 < 32 or y2 - y1 < 32:
            continue
        reg = (x1, y1, x2, y2)
        rz = model.predict(frame[y1:y2, x1:x2], **{**kw, "imgsz": zoom_sz})[0]
        found = [[a + x1, b + y1, c + x1, d + y1] for a, b, c, d in rz.boxes.xyxy.tolist()]
        whole = [f for f in found if not ((f[0] <= x1 + 3 and x1 > 0) or (f[1] <= y1 + 3 and y1 > 0)
                                          or (f[2] >= x2 - 3 and x2 < w) or (f[3] >= y2 - 3 and y2 < h))]
        kept = [b for b in boxes
                if not (_inside(b, reg) > 0.8 and any(_overlap(b, f) > 0.5 for f in whole))]
        boxes = kept + [f for f in found if not any(_overlap(f, b) > 0.5 for b in kept)]
    return boxes


def show_window(reader, view, lock):
    """영상 창: 장면을 계속 보여 주고, 마지막 분석의 녹색 상자와 시각·인원을 그린다.
    q 또는 Esc, 창 닫기로 끝낸다. 화면은 저장하지 않는다."""
    import cv2
    import numpy as np
    from PIL import Image, ImageDraw

    win = "People counter (q: quit)"   # 창 제목은 영어로 (Windows에서 한글 제목이 깨짐)
    cv2.namedWindow(win, cv2.WINDOW_AUTOSIZE)   # 창 크기 = 줄인 영상 크기 (잘림 없음)
    font, small = load_font(40), load_font(26)
    green = (0, 230, 0)

    while True:
        frame = reader.latest()
        with lock:
            v = dict(view)
        if frame is None:
            img = np.zeros((1080, 1920, 3), np.uint8)
        else:
            img = frame.copy()
            for x1, y1, x2, y2 in v["boxes"]:
                cv2.rectangle(img, (int(x1), int(y1)), (int(x2), int(y2)), green[::-1], 4)

        now = time.strftime("%Y-%m-%d %H:%M:%S")
        if frame is None:
            line1, line2 = f"{now}   카메라 연결 중…", "연결되면 영상이 나옵니다"
        elif v.get("msg"):
            line1, line2 = f"{now}   {v['msg']}", ""
        elif v["smooth"] is None:
            line1, line2 = f"{now}   첫 분석 중…", ""
        else:
            line1 = f"{now}   현재 인원 {v['smooth']}명"
            line2 = f"녹색 상자: {v['at']} 분석 (이 장면 {v['raw']}명, {v['sec']:.1f}초 걸림)"

        # 글씨는 영상 위에 바로 쓰되 배경 띠 없이 글자만 (검은 테두리로 읽기 쉽게).
        # 불투명 띠로 덮으면 화면 맨 위의 안쪽 테이블 사람들이 가려진다 (2026-12-06 사용자 지적).
        if font:   # 한글은 PIL로, 글씨가 들어가는 위쪽 부분만 변환 (전체를 PIL로 바꾸면 느림)
            top = Image.fromarray(cv2.cvtColor(img[:110], cv2.COLOR_BGR2RGB))
            d = ImageDraw.Draw(top)
            d.text((16, 6), line1, font=font, fill=green, stroke_width=3, stroke_fill=(0, 0, 0))
            d.text((16, 60), line2, font=small, fill=(255, 255, 255), stroke_width=3, stroke_fill=(0, 0, 0))
            img[:110] = cv2.cvtColor(np.array(top), cv2.COLOR_RGB2BGR)
        else:      # 한글 글꼴이 없으면 영어로
            n = "-" if v["smooth"] is None else v["smooth"]
            txt = f"{now}  people: {n}"
            cv2.putText(img, txt, (16, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.5, (0, 0, 0), 7)
            cv2.putText(img, txt, (16, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.5, green[::-1], 3)

        # 원본(1920x1080)은 노트북 화면보다 커서 창에서 잘린다 → 화면에 맞게 직접 줄여서 보여 준다
        h, w = img.shape[:2]
        scale = min(1.0, SHOW_MAX_W / w, SHOW_MAX_H / h)
        if scale < 1.0:
            img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        cv2.imshow(win, img)
        key = cv2.waitKey(30) & 0xFF
        closed = cv2.getWindowProperty(win, cv2.WND_PROP_VISIBLE) < 1
        if key in (ord("q"), 27) or closed:
            cv2.destroyAllWindows()
            return


RUN_FILE = Path("logs/run_state.json")   # 지난 실행이 정상 종료였는지 (비정상 종료 진단용)
FRESH_SEC = 40          # 사람 세기가 이 시간 넘게 상태를 새로 쓰지 못하면 '분석 지연'으로 보낸다 (옛 숫자 금지)
FROZEN_DIFF = 0.1       # 장면 간 차이가 이보다 작으면 '같은 화면' (밤 빈 화면 실측 잡음 0.85~0.96)
FROZEN_SEC = 60         # 같은 화면이 이만큼 계속되면 '화면 멈춤'
BLANK_STD = 4           # 화면 밝기 편차가 이보다 작으면 단색 화면 (신호 없음·검은 화면)


def read_prev_run():
    """지난 실행이 어떻게 끝났는지. end: clean(정상 종료) / crash(오류) / error(시작 실패) / unclean(기록 없이 끊김)
    gap: 지난 실행의 마지막 '살아 있음' 기록부터 지금까지 초. 처음 실행이면 None."""
    try:
        d = json.loads(RUN_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return {"end": d.get("end") or "unclean", "gap": max(0, round(time.time() - float(d.get("alive") or time.time())))}


def write_run(run_id, end=None):
    try:
        RUN_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = RUN_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"run": run_id, "alive": time.time(), "end": end}), encoding="utf-8")
        os.replace(tmp, RUN_FILE)
    except OSError as e:
        log.warning("실행 기록 파일을 쓸 수 없음: %s", e)


def scene(frame):
    """장면을 작게 줄여 채도(흑백 여부)·밝기·편차를 잰다. 줄인 흑백 장면은 '화면 멈춤' 비교용 (저장하지 않음)."""
    import cv2
    import numpy as np
    small = cv2.resize(frame, (192, 108), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
    sat = float(cv2.cvtColor(small, cv2.COLOR_BGR2HSV)[..., 1].mean())
    return {"small": gray, "sat": sat, "bri": float(gray.mean()), "std": float(gray.std())}


def main():
    ap = argparse.ArgumentParser(description="탁구장 현재 인원 세기")
    ap.add_argument("--show", action="store_true", help="감지 결과 미리보기 창 (q로 종료)")
    ap.add_argument("--quiet", action="store_true", help="매초 인원 출력 끄기")
    args = ap.parse_args()

    cfg = load_config()
    setup_logging(cfg, args.quiet)

    run_id = secrets.token_hex(4)          # 이번 실행 이름 (서버가 재시작·두 대 동시 전송을 가림)
    prev = read_prev_run()
    write_run(run_id)
    started = time.time()
    pc_name = (cfg["pc_name"] or socket.gethostname())[:40]
    log.info("시작 (버전 %s, PC %s, 지난 실행: %s)", VERSION, pc_name,
             f"{prev['end']}, 마지막 기록 {prev['gap']}초 전" if prev else "기록 없음")

    import psutil
    proc = psutil.Process()
    proc.cpu_percent(None)
    diag = {"ms": deque(maxlen=10), "sat": None, "bri": None}
    holder = {"reader": None}

    def extra():
        """보낼 때마다 덧붙이는 실행 정보와 진단 정보 (관계자 화면용)"""
        r = holder["reader"]
        ms = diag["ms"]
        return {"run": run_id, "pc": pc_name, "v": VERSION, "prev": prev, "diag": {
            "up": round(time.time() - psutil.boot_time()), "run_s": round(time.time() - started),
            "fps": round(r.fps, 1) if r else None, "ms": round(sum(ms) / len(ms)) if ms else None,
            "sat": diag["sat"], "bri": diag["bri"], "cpu": round(proc.cpu_percent(None)),
            "mem": round(proc.memory_info().rss / 1e6), "fail": poster.fail_total if poster else 0}}

    state = State(cfg["output_json"])
    state.set(None, "starting")
    if cfg["web_port"]:
        start_web(int(cfg["web_port"]), state)
    poster = Poster(cfg["api_url"], cfg["api_token"], extra) if cfg["api_url"] else None
    stopping = threading.Event()
    last_key = [("starting", None)]

    def payload_of(d):
        return {"count": d["count"], "status": d["status"], "reason": d.get("reason"),
                "age": round(time.time() - d["updated"])}   # age: 이 상태를 몇 초 전에 정했는지

    def publish(count, status, reason=None):
        if stopping.is_set():   # 끝내는 중에는 '측정 안 함'을 덮지 않는다
            return
        state.set(count, status, reason)
        if poster and (status, reason) != last_key[0]:   # 상태가 바뀌면 헬스 체크를 기다리지 않고 바로 알린다
            with state.lock:
                poster.send(payload_of(state.data))
        last_key[0] = (status, reason)

    def heartbeat():
        """post_every마다 '살아 있음 + 지금 상태'를 보내고, 살아 있음 기록 파일을 새로 쓴다.
        사람 세기가 FRESH_SEC 넘게 상태를 새로 쓰지 못했으면 옛 숫자 대신 '분석 지연'(slow)을 보낸다."""
        warned = False
        while not stopping.is_set():
            with state.lock:
                d = dict(state.data)
            age = time.time() - d["updated"]
            stale = age > FRESH_SEC and d["status"] not in ("starting", "stopped")
            if stale and not warned:
                log.warning("사람 세기가 %d초 넘게 멈춰 있습니다 (분석 지연으로 알림)", age)
            warned = stale
            if poster:
                poster.send({"count": None, "status": "slow", "reason": None, "age": round(age)} if stale else payload_of(d))
            write_run(run_id)
            stopping.wait(float(cfg["post_every"]))

    threading.Thread(target=heartbeat, daemon=True).start()   # 켜지자마자 '연결 중'을 보낸다

    import cv2
    import numpy as np
    import torch
    from ultralytics import YOLO

    # CPU 전용 PC에서 다른 작업을 방해하지 않게 스레드 수를 제한
    torch.set_num_threads(int(cfg["threads"]))
    cv2.setNumThreads(1)

    try:
        model = YOLO(cfg["model"])
    except Exception as e:   # 모델 파일이 없고 내려받지도 못한 경우 등
        log.exception("사람 검출 모델을 불러올 수 없어 끝냅니다")
        stopping.set()
        state.set(None, "error", "model")
        if poster:
            poster.send_now(payload_of(state.data))
        write_run(run_id, "error")
        raise SystemExit(f"모델을 불러올 수 없음: {e}")
    interval, smooth_n = float(cfg["interval"]), int(cfg["smooth_n"])
    smooth_rank = int(cfg["smooth_rank"])
    dark_sat = float(cfg["dark_saturation"])
    dark_check = float(cfg["dark_check_every"])
    zoom_regions, zoom_sz = list(cfg["zoom_regions"] or []), int(cfg["zoom_imgsz"])
    compare_log = BASE / cfg["compare_log"] if cfg["compare_log"] else None
    if compare_log and not compare_log.exists():
        compare_log.parent.mkdir(parents=True, exist_ok=True)
        compare_log.write_text("시각,이번 장,중앙값,세 번째로 큰 값\n", encoding="utf-8")
    predict_kw = dict(classes=[0], conf=float(cfg["conf"]), imgsz=int(cfg["imgsz"]),
                      device="cpu", verbose=False)
    test_slow = float(os.environ.get("PC_TEST_SLOW") or 0)
    test_crash = int(os.environ.get("PC_TEST_CRASH") or 0)

    stats = {"n": 0, "ms": 0.0, "dark": 0, "since": time.time()}
    reader = FrameReader(build_url(cfg), keep_latest=args.show)
    holder["reader"] = reader
    reader.start()
    # 영상 창과 나누는 마지막 분석 결과
    view = {"boxes": [], "raw": None, "smooth": None, "at": "-", "sec": 0.0, "msg": ""}
    view_lock = threading.Lock()

    def count_loop():
        loop_started = time.time()
        recent = deque(maxlen=smooth_n)
        # bw: 화면이 흑백(적외선)임. is_dark: 흑백이고 사람도 없어 '불 꺼짐'으로 쉬는 중
        # (2026-12-10: 사람이 있는데도 카메라가 10:13까지 흑백이었다. 흑백만으로는 불이 꺼졌는지 모른다)
        bw, is_dark, dark_n, lit_n = False, False, 0, 0
        probe_at, hits, last_smooth = 0.0, 0, 0
        prev_small, same_since = None, None
        last_frame_at = time.time()
        counted = 0

        def reset(msg):
            recent.clear()  # 다시 세기 시작하면 예전 값과 섞지 않음
            with view_lock:
                view.update(boxes=[], raw=None, smooth=None, msg=msg)

        next_t = time.time()
        while True:
            wait = next_t - time.time()
            if wait > 0:
                time.sleep(wait)
            next_t = max(next_t + interval, time.time())  # 분석이 interval보다 오래 걸리면 밀리지 않게

            frame = reader.get(timeout=5)
            if frame is None:
                # 시작 직후 카메라에 연결되는 몇 초 동안은 '끊김'이 아니라 '시작 중'으로 둔다
                # (재시작할 때마다 끊김 기록이 통계에 쌓이지 않게)
                if last_key[0][0] == "starting" and time.time() - loop_started < 30:
                    publish(None, "starting")
                    continue
                # 연결은 살아 있는데 장면이 잠깐 안 오면, 마지막 장면부터 15초까지는 상태를 새로 쓰지 않고 기다린다.
                # (한 번 못 받았다고 바로 '멈춤'으로 바꾸면 불 꺼짐↔멈춤이 번갈아 바뀐다: 2026-12-06 B6 시험)
                # 그동안 헬스 체크는 마지막 상태를 'age(몇 초 전에 정했는지)'와 함께 보내므로 서버가 실제 시각을 안다.
                if reader.connected and time.time() - last_frame_at < 15:
                    continue
                reset("카메라 연결 안 됨")
                prev_small, same_since = None, None
                # 끊긴 동안에도 계속 상태를 새로 쓴다 (헬스 체크가 post_every마다 보냄)
                publish(None, "disconnected", reader.reason or "stalled")
                continue

            last_frame_at = time.time()
            sc = scene(frame)
            diag.update(sat=round(sc["sat"], 1), bri=round(sc["bri"]))
            # 1) 단색 화면: 녹화기가 카메라 신호가 없을 때 보내는 화면이거나 검은 화면
            if sc["std"] < BLANK_STD:
                reset("카메라 신호 없음 (단색 화면)")
                publish(None, "disconnected", "blank")
                continue
            # 2) 같은 화면 반복: 영상이 멈춤 (실제 영상은 사람이 없어도 잡음 때문에 조금씩 다르다)
            same = prev_small is not None and float(np.abs(sc["small"] - prev_small).mean()) < FROZEN_DIFF
            prev_small = sc["small"]
            same_since = (same_since or time.time()) if same else None
            if same_since and time.time() - same_since >= FROZEN_SEC:
                reset("화면 멈춤 (같은 화면 반복)")
                publish(None, "disconnected", "frozen")
                continue
            # 3) 불 꺼짐: 불을 끄면 카메라가 적외선 흑백으로 바뀐다 (어둡지 않고 색만 없음, 2026-12-06 실측).
            #    다만 불을 켜도 카메라가 늦게 컬러로 바뀌는 날이 있어, 흑백이면서 사람도 없어야 '불 꺼짐'으로 본다.
            if sc["sat"] < dark_sat:
                dark_n, lit_n = dark_n + 1, 0
            else:
                dark_n, lit_n = 0, lit_n + 1
            fresh = last_key[0][0] not in ("ok", "dark")   # 막 시작했거나 다시 연결됨: 바로 판단
            now = time.time()
            if not bw and dark_n >= (1 if fresh else 3):
                bw = True
                if last_smooth and not fresh:   # 사람이 있는 채로 흑백이 됨: 흑백 화면으로 계속 센다
                    log.info("흑백 화면 (채도 %.1f)이지만 사람이 있어 계속 셉니다", sc["sat"])
                else:
                    is_dark, hits = True, 0
                    probe_at = now if fresh else now + dark_check   # 막 켰으면 바로 한 번 본다
                    log.info("불 꺼짐 (흑백 화면, 채도 %.1f): 사람 세기를 쉽니다", sc["sat"])
            elif bw and lit_n >= (1 if fresh else 2):
                bw = is_dark = False
                log.info("불 켜짐 (채도 %.1f): 사람 세기를 다시 합니다", sc["sat"])
            if is_dark and now >= probe_at:
                # 쉬는 동안에도 dark_check초마다 사람을 본다. 잡히면 다음 장(interval 뒤)도 보고, 3장 연달아면 다시 센다
                found = len(detect_people(model, frame, predict_kw, zoom_regions, zoom_sz))
                hits = hits + 1 if found else 0
                probe_at = now if found else now + dark_check
                if hits >= 3:
                    is_dark = False
                    reset("")
                    log.info("흑백 화면이지만 사람이 보여 (%d명) 사람 세기를 다시 합니다", found)
                    continue
            if is_dark:
                reset("불 꺼짐 (흑백 화면): 세지 않음")
                publish(None, "dark")
                stats["dark"] += 1
                continue

            t0 = time.perf_counter()
            boxes = detect_people(model, frame, predict_kw, zoom_regions, zoom_sz)
            if test_slow:
                time.sleep(test_slow)
            ms = (time.perf_counter() - t0) * 1000
            counted += 1
            if test_crash and counted >= test_crash:
                raise RuntimeError("시험용 오류 (PC_TEST_CRASH)")
            diag["ms"].append(ms)
            raw = len(boxes)
            recent.append(raw)
            if smooth_rank > 0:   # rank번째로 큰 값 (모인 값이 그보다 적으면 가장 작은 값)
                smooth = sorted(recent, reverse=True)[min(smooth_rank, len(recent)) - 1]
            else:
                smooth = int(statistics.median(recent) + 0.5)  # 2.5명 → 3명 (int()는 항상 내림)
            tick.info("순간 %d명 / 현재 인원 %d명  (%.0fms)", raw, smooth, ms)
            if compare_log:   # 중앙값과 '세 번째로 큰 값' 비교 기록 (숫자만)
                third = sorted(recent, reverse=True)[min(2, len(recent) - 1)]
                med = int(statistics.median(recent) + 0.5)
                with open(compare_log, "a", encoding="utf-8") as fp:
                    fp.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')},{raw},{med},{third}\n")
            publish(smooth, "ok")
            last_smooth = smooth
            if bw and len(recent) == smooth_n and smooth == 0:   # 흑백이고 1분 동안 사람 없음 → 불 꺼짐
                is_dark, hits, probe_at = True, 0, time.time() + dark_check
                log.info("불 꺼짐 (흑백 화면이고 사람 없음): 사람 세기를 쉽니다")
            with view_lock:
                view.update(boxes=boxes, raw=raw, smooth=smooth,
                            at=time.strftime("%H:%M:%S"), sec=ms / 1000, msg="")

            stats["n"] += 1
            stats["ms"] += ms
            now = time.time()
            if now - stats["since"] >= 600:  # 10분마다 상태 기록 (장시간 점검용)
                log.info("10분 요약: 분석 %d회, 평균 %.0fms, 불 꺼짐 %d회, 현재 인원 %d명, 메모리 %s",
                         stats["n"], stats["ms"] / max(stats["n"], 1), stats["dark"], smooth, rss_mb())
                stats.update(n=0, ms=0.0, dark=0, since=now)

    def count_thread():
        try:
            count_loop()
        except Exception:
            # 분석이 죽으면 프로그램째 끝낸다 → 작업 스케줄러가 1분 뒤 다시 시작
            log.exception("분석 중 오류로 종료합니다")
            stopping.set()
            state.set(None, "error", "crash")
            if poster:
                poster.send_now(payload_of(state.data))
            write_run(run_id, "crash")
            os._exit(1)

    worker = threading.Thread(target=count_thread, daemon=True)
    worker.start()
    try:
        if args.show:
            show_window(reader, view, view_lock)   # 창은 메인 스레드에서 (macOS 요구 사항)
        else:
            while worker.is_alive():
                worker.join(1)
    finally:
        # 정상 종료(창 닫기, Ctrl+C, 종료 신호)를 홈페이지에 알린다 → "PC 꺼짐·인터넷 끊김"과 구분
        stopping.set()
        reader.stop.set()
        state.set(None, "stopped")
        if poster:
            poster.send_now(payload_of(state.data))
        write_run(run_id, "clean")
        log.info("종료합니다")


def rss_mb():
    try:
        import psutil
        return f"{psutil.Process().memory_info().rss / 1e6:.0f}MB"
    except ImportError:
        return "?"


def _stop_signal(signum, frame):
    raise KeyboardInterrupt   # 종료 신호도 Ctrl+C처럼 처리해서 'stopped'를 보내고 끝낸다


if __name__ == "__main__":
    import signal
    for name in ("SIGTERM", "SIGBREAK"):   # SIGBREAK: Windows 콘솔 Ctrl+Break
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), _stop_signal)
    try:
        main()
    except KeyboardInterrupt:
        pass
