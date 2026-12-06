"""
탁구장 현재 인원 세기 (RTSP + YOLO)

녹화기 RTSP 영상에서 interval초마다 그림 한 장을 꺼내 YOLO로 사람 수를 세고,
최근 smooth_n장의 중앙값을 '현재 인원'으로 count.json에 쓴다. 영상/프레임은 저장하지 않는다.

설정: config.json (없으면 기본값) → 환경변수(PC_RTSP_URL, PC_API_URL, PC_API_TOKEN)가 덮어씀
실행: python person_counter.py          창 없이 숫자만 셈 (자동 실행용)
      python person_counter.py --show   영상 창을 띄워 녹색 상자·시각·인원을 함께 보여 줌 (q로 종료)
      --quiet: 분석할 때마다 콘솔에 찍는 인원 출력 끄기
"""
import os

# RTSP를 TCP로 받기 (UDP보다 끊김/깨짐이 적음). cv2 import 전에 설정해야 효과가 있음.
os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")  # 의미 없는 경고 줄이기

import argparse
import json
import logging
import queue
import statistics
import threading
import time
import urllib.request
from urllib.parse import quote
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
    "smooth_n": 10,           # 최근 N회 값의 중앙값을 현재 인원으로
    "threads": 2,             # 추론에 쓸 CPU 스레드 수 (탁구장 PC 부담 제한)
    "output_json": "count.json",
    "api_url": "",            # 홈페이지 서버 주소. 비우면 전송 안 함
    "api_token": "",          # 가능하면 환경변수 PC_API_TOKEN으로
    "post_every": 15,         # 전송 주기(초)
    "web_port": 8080,         # 같은 와이파이의 휴대폰용 페이지. 0이면 끔
    "log_file": "logs/person_counter.log",
}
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
        self.data = {"count": None, "status": "starting", "updated": time.time()}

    def set(self, count, status):
        with self.lock:
            self.data = {"count": count, "status": status, "updated": time.time()}
            body = json.dumps(self.data)
        if self.path:
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(body, encoding="utf-8")
            os.replace(tmp, self.path)  # 쓰는 도중 읽혀도 깨지지 않게

    def json_bytes(self):
        with self.lock:
            return json.dumps(self.data).encode()


class Poster:
    """숫자만 홈페이지 서버로 보낸다. 네트워크가 느려도 분석 루프를 막지 않도록 별도 스레드."""

    def __init__(self, url, token):
        self.url, self.token = url, token
        self.q = queue.Queue(maxsize=1)
        threading.Thread(target=self._run, daemon=True).start()

    def send(self, payload):
        try:
            self.q.get_nowait()  # 밀린 값은 버리고 최신 값만
        except queue.Empty:
            pass
        self.q.put_nowait(payload)

    def _post(self, payload, timeout):
        req = urllib.request.Request(self.url, data=json.dumps(payload).encode(), method="POST")
        req.add_header("Content-Type", "application/json")
        # Cloudflare는 기본 이름표(Python-urllib)를 봇으로 보고 403(error 1010)으로 막는다
        req.add_header("User-Agent", "PingPongPeopleCounter/1.0")
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                r.read()
        except Exception as e:
            log.warning("전송 실패: %s", e)

    def send_now(self, payload, timeout=3):
        """프로그램을 끝낼 때처럼 기다렸다 보내야 할 때 (최대 timeout초)."""
        self._post(payload, timeout)

    def _run(self):
        while True:
            self._post(self.q.get(), 10)


def start_web(port, state):
    """index.html과 count.json 두 개만 내보내는 작은 서버 (폴더 목록 노출 없음)."""
    page = (BASE / "web" / "index.html").read_bytes()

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
        self.connected = False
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
                log.warning("연결 실패. 10초 후 재시도")
                self.stop.wait(10)
                continue
            log.info("연결됨 (%dx%d, %.0ffps)", cap.get(cv2.CAP_PROP_FRAME_WIDTH),
                     cap.get(cv2.CAP_PROP_FRAME_HEIGHT), cap.get(cv2.CAP_PROP_FPS))
            self.connected = True
            fail = 0
            last_ok = time.time()
            while not self.stop.is_set():
                if not cap.grab():
                    fail += 1
                    # 바로 실패하는 경우(연결 끊김)는 횟수로, 응답 없이 멈춘 경우는
                    # grab() 한 번이 읽기 제한시간만큼 걸리므로 시간으로 판단한다.
                    if fail > 30 or time.time() - last_ok > 15:
                        log.warning("스트림 끊김")
                        break
                    time.sleep(0.1)
                    continue
                fail = 0
                last_ok = time.time()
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


def main():
    ap = argparse.ArgumentParser(description="탁구장 현재 인원 세기")
    ap.add_argument("--show", action="store_true", help="감지 결과 미리보기 창 (q로 종료)")
    ap.add_argument("--quiet", action="store_true", help="매초 인원 출력 끄기")
    args = ap.parse_args()

    cfg = load_config()
    setup_logging(cfg, args.quiet)

    import cv2
    import torch
    from ultralytics import YOLO

    # CPU 전용 PC에서 다른 작업을 방해하지 않게 스레드 수를 제한
    torch.set_num_threads(int(cfg["threads"]))
    cv2.setNumThreads(1)

    state = State(cfg["output_json"])
    state.set(None, "starting")
    if cfg["web_port"]:
        start_web(int(cfg["web_port"]), state)
    poster = Poster(cfg["api_url"], cfg["api_token"]) if cfg["api_url"] else None

    model = YOLO(cfg["model"])
    interval, smooth_n = float(cfg["interval"]), int(cfg["smooth_n"])
    predict_kw = dict(classes=[0], conf=float(cfg["conf"]), imgsz=int(cfg["imgsz"]),
                      device="cpu", verbose=False)

    last_post = 0.0
    last_status = "starting"
    stats = {"n": 0, "ms": 0.0, "since": time.time()}

    def publish(count, status):
        nonlocal last_post, last_status
        state.set(count, status)
        now = time.time()
        # 상태가 바뀌면(끊김·복구) 주기와 관계없이 바로 알린다
        if poster and (now - last_post >= cfg["post_every"] or status != last_status):
            poster.send(dict(state.data))
            last_post = now
        last_status = status

    reader = FrameReader(build_url(cfg), keep_latest=args.show)
    reader.start()
    # 영상 창과 나누는 마지막 분석 결과
    view = {"boxes": [], "raw": None, "smooth": None, "at": "-", "sec": 0.0}
    view_lock = threading.Lock()

    def count_loop():
        started = time.time()
        recent = deque(maxlen=smooth_n)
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
                if last_status == "starting" and time.time() - started < 30:
                    continue
                if last_status != "disconnected":
                    publish(None, "disconnected")
                    recent.clear()  # 다시 연결되면 예전 값과 섞지 않음
                    with view_lock:
                        view.update(boxes=[], raw=None, smooth=None)
                continue

            t0 = time.perf_counter()
            r = model.predict(frame, **predict_kw)[0]
            ms = (time.perf_counter() - t0) * 1000
            raw = len(r.boxes)
            recent.append(raw)
            smooth = int(statistics.median(recent) + 0.5)  # 2.5명 → 3명 (int()는 항상 내림)
            tick.info("순간 %d명 / 현재 인원 %d명  (%.0fms)", raw, smooth, ms)
            publish(smooth, "ok")
            with view_lock:
                view.update(boxes=r.boxes.xyxy.tolist(), raw=raw, smooth=smooth,
                            at=time.strftime("%H:%M:%S"), sec=ms / 1000)

            stats["n"] += 1
            stats["ms"] += ms
            now = time.time()
            if now - stats["since"] >= 600:  # 10분마다 상태 기록 (장시간 점검용)
                log.info("10분 요약: 분석 %d회, 평균 %.0fms, 현재 인원 %d명, 메모리 %s",
                         stats["n"], stats["ms"] / max(stats["n"], 1), smooth, rss_mb())
                stats.update(n=0, ms=0.0, since=now)

    def count_thread():
        try:
            count_loop()
        except Exception:
            # 분석이 죽으면 프로그램째 끝낸다 → 작업 스케줄러가 1분 뒤 다시 시작
            log.exception("분석 중 오류로 종료합니다")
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
        reader.stop.set()
        state.set(None, "stopped")
        if poster:
            poster.send_now(dict(state.data))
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
