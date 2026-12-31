/**
 * 탁구장 현재 인원 - 받는 서버 (Cloudflare Workers + D1)
 *
 * 탁구장 PC(person_counter.py)가 15초마다 보내는 인원 숫자를 받아
 *   - latest : 지금 값 한 줄
 *   - slots  : 10분 단위 집계 (평균·최대·최소, 주/월/분기/반기/년 분석용)
 *   - summary: 회원 통계를 미리 계산해 둔 것 (오늘 10분 단위, 최근 30일 요일×시간대, 날씨와 인원)
 *   - events : 상태 변화 기록 (관계자 점검)
 * 에 저장하고, 숫자와 페이지를 내보낸다. 영상이나 화면은 받지 않는다.
 *
 * 페이지 파일(web/의 index.html·stats.html·card.html·dash.css·dash.js·sw.js·아이콘)은 Cloudflare 정적 파일로 나간다
 * (wrangler.toml [assets]). 정적 파일은 무료 한도의 요청 수에 들어가지 않는다. 이 Worker는 아래만 처리한다.
 *
 *   POST /api/count   탁구장 PC만 (Authorization: Bearer <API_TOKEN>)
 *   GET  /now         문장 페이지: "현재(17:45) 홍제미탁구클럽엔 대략 5명의 회원이 있습니다."
 *   GET  /now.txt     같은 문장, 글자만
 *   GET  /now.json    지금 상태 + 문장 + 평소(같은 요일·시간대) 평균 + 새로 받는 주기(poll, poll_for)
 *   GET  /count.json  {"count":4,"status":"ok","updated":…, "poll":30, "poll_for":600} (숫자 카드)
 *   GET  /public.json 회원 통계 (미리 계산해 둔 것, 휴대폰이 5분 저장): 오늘 10분 단위, 최근 30일 요일×시간대, 날씨와 인원
 *   GET  /admin/      관계자 대시보드 (web/admin.html). 비밀번호(Worker secret ADMIN_PASSWORD)
 *   GET  /admin/status.json 관계자 점검: 연결 고리별 상태, 원인과 확인할 곳, 진단 정보, 상태 변화 기록
 *   GET  /admin/stats.json  기간별 집계 (관계자만) ?unit=slot|hour|day|week|month|quarter|half|year|weekday_hour|hour_of_day|weekday
 *                     &from=YYYY-MM-DD&to=YYYY-MM-DD
 *   GET  /healthz     상태 확인
 */
import ADMIN_PAGE from "../../web/admin.html";

// 지금 인원을 보는 화면이 새로 받는 주기 (docs/TEST.md 10장: Cloudflare 무료 한도)
// 보고 있는 동안 POLL_EVERY초마다, 처음 연 뒤 POLL_FOR초가 지나면 멈춘다. 환경변수로 바꿀 수 있다 (시험용).
const POLL_EVERY = 30;
const POLL_FOR = 600;
const poll = (env) => ({ poll: Number(env.POLL_EVERY) || POLL_EVERY, poll_for: Number(env.POLL_FOR) || POLL_FOR });

const SLOT_SEC = 600;          // 10분

// 날씨: 1시간마다 예약 실행(wrangler.toml [triggers])으로 홍제동 현재 날씨를 받아 D1 weather에 쌓는다.
// 날씨에 따라 오는 사람 수가 다른지 보려는 기록이다 (2026-12-07 사용자 요청). 키가 필요 없는 Open-Meteo
// (비상업 무료, 출처 표시 CC BY 4.0). 회원 화면에는 now.json에 붙여 보낸다 (요청 수 증가 없음).
// models=icon_seamless(독일 기상청): 기본 모델은 0도 안팎의 눈을 이슬비로 준다 (2026-12-31 실제로 눈인데 0.3도 '이슬비').
// 김포공항 관측 세 겨울과 비교해 눈 온 시간을 눈이라고 한 비율이 23% → 44%, 기온 차이도 더 작다 (docs/TEST.md).
const WEATHER_URL = "https://api.open-meteo.com/v1/forecast?latitude=37.589&longitude=126.944"
  + "&current=temperature_2m,precipitation,weather_code&timezone=Asia%2FSeoul&models=icon_seamless";
const WEATHER_MAX_AGE = 2 * 3600;   // 이보다 오래된 날씨는 보여 주지 않는다 (옛 정보 금지)
function weatherText(c) {
  if (c === 0) return "맑음";
  if (c === 1) return "대체로 맑음";
  if (c === 2) return "구름 조금";
  if (c === 3) return "흐림";
  if (c === 45 || c === 48) return "안개";
  if (c >= 51 && c <= 57) return "이슬비";
  if (c >= 61 && c <= 67) return "비";
  if (c >= 71 && c <= 77) return "눈";
  if (c >= 80 && c <= 82) return "소나기";
  if (c === 85 || c === 86) return "눈";
  if (c >= 95) return "뇌우";
  return "";
}
async function fetchWeather(env) {
  const res = await fetch(WEATHER_URL, { headers: { "User-Agent": "PingPongPeopleCounter/1.0" } });
  if (!res.ok) throw new Error(`weather http ${res.status}`);
  const c = (await res.json()).current || {};
  if (num(c.temperature_2m) == null || !Number.isInteger(c.weather_code)) throw new Error("weather empty");   // 빈 값으로 지난 기록을 덮지 않는다
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT OR REPLACE INTO weather (hour, temp, precip, code, at) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(now - (now % 3600), num(c.temperature_2m), num(c.precipitation), c.weather_code, now)
    .run();
}

// 공휴일 (2026-12-26 사용자 결정): 공공데이터포털 '한국천문연구원_특일 정보'(인증키는 Worker secret HOLIDAY_KEY).
// 날씨 예약 실행(1시간마다) 때 받은 지 7일이 됐으면 올해·내년 목록을 받아 summary 'holidays'에 둔다 (일주일에 2번 호출, 사용자 결정).
// 임시공휴일처럼 나중에 정해지는 날이 있어 가끔 다시 받는다. 실패하면 받을 때까지 1시간마다 다시 한다.
// 받지 못해도 지난 목록을 그대로 쓰고, 목록이 없으면 회원 화면에 공휴일 표시만 빠진다 (사용자 요청: 연결이 안 돼도 화면에 이상 없게).
// 받기 실패·다시 성공·사용 기간 끝나기 두 달 전은 관계자 기록(events 'holiday')에 남긴다.
const HOLIDAY_URL = "https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo";
const HOLIDAY_NAMES = { "기독탄신일": "성탄절", "1월1일": "새해 첫날" };   // 흔히 부르는 이름으로
const HOLIDAY_EVERY_DAYS = 7;   // 목록을 다시 받는 간격 (한국 날짜 기준)
const HOLIDAY_WARN_DAYS = 60;   // 인증키 사용 기간(HOLIDAY_KEY_UNTIL)이 이만큼 남으면 관계자 화면에 알린다
async function holidayYear(env, year) {
  const res = await fetch(`${HOLIDAY_URL}?serviceKey=${encodeURIComponent(env.HOLIDAY_KEY)}&solYear=${year}&numOfRows=100&_type=json`,
    { headers: { "User-Agent": "PingPongPeopleCounter/1.0" }, signal: AbortSignal.timeout(10000) });
  const t = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let d;
  try { d = JSON.parse(t); } catch {   // 인증키 오류 등은 XML로 온다
    throw new Error((t.match(/<returnAuthMsg>([^<]+)/) || t.match(/<resultMsg>([^<]+)/) || [, "알 수 없는 응답"])[1]);
  }
  const h = d?.response?.header;
  if (h?.resultCode !== "00") throw new Error(`${h?.resultCode} ${h?.resultMsg}`);
  const it = d.response.body?.items?.item || [];
  return (Array.isArray(it) ? it : [it]).filter((i) => i.isHoliday === "Y")
    .map((i) => [String(i.locdate).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3"), HOLIDAY_NAMES[i.dateName] || i.dateName]);
}
/** 저장해 둔 JSON. 없거나 깨졌으면 null (한 줄이 깨져도 화면 전체가 안 열리지 않게) */
function parse(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }
/** 저장해 둔 공휴일 { days: {"2026-12-25": "성탄절"}, ok_at, try_at, err, warned }. 없거나 깨졌으면 빈 값 */
async function holidayData(env) {
  try {
    const r = await env.DB.prepare("SELECT data FROM summary WHERE key = 'holidays'").first();
    return parse(r?.data) || {};
  } catch { return {}; }
}
/** 인증키 사용 기간이 며칠 남았나 (HOLIDAY_KEY_UNTIL "2028-12-26", 한국 날짜 기준). 정하지 않았으면 null */
function holidayKeyLeft(env, now) {
  const u = env.HOLIDAY_KEY_UNTIL;
  if (!/^\d{4}-\d\d-\d\d$/.test(u || "")) return null;
  return Math.round((Date.parse(u + "T00:00:00Z") - Date.parse(kstDate(now) + "T00:00:00Z")) / 86400e3);
}
async function refreshHolidays(env) {
  if (!env.HOLIDAY_KEY) return;
  const now = Math.floor(Date.now() / 1000), today0 = kstDay(kstDate(now));
  const h = await holidayData(env), events = [];
  const left = holidayKeyLeft(env, now);
  if (left != null && left <= HOLIDAY_WARN_DAYS && h.warned !== env.HOLIDAY_KEY_UNTIL) {   // 두 달 전에 한 번 기록
    events.push({ expire: env.HOLIDAY_KEY_UNTIL, left }); h.warned = env.HOLIDAY_KEY_UNTIL;
  }
  if (!((h.ok_at || 0) >= today0 - (HOLIDAY_EVERY_DAYS - 1) * 86400)) {   // 받은 날부터 7일째면 (실패하면 다음 예약 실행 때 다시)
    const year = Number(kstDate(now).slice(0, 4));
    try {
      const got = await Promise.all([year, year + 1].map((y) => holidayYear(env, y)));
      const days = Object.fromEntries(Object.entries(h.days || {}).filter(([k]) => Number(k.slice(0, 4)) >= year));
      [year, year + 1].forEach((y, i) => {
        if (!got[i].length && Object.keys(days).some((k) => k.startsWith(y + "-"))) return;   // 빈 답이면 전에 받은 그해 목록을 지우지 않는다
        for (const k of Object.keys(days)) if (k.startsWith(y + "-")) delete days[k];
        for (const [k, name] of got[i]) days[k] = days[k] ? `${days[k]} · ${name}` : name;
      });
      if (h.err) events.push({ ok: true, n: Object.keys(days).length });
      Object.assign(h, { days, ok_at: now, err: null, err_at: null });
    } catch (e) {
      const why = String(e.message || e).slice(0, 120);
      if (!h.err) { events.push({ ok: false, why, had: Object.keys(h.days || {}).length }); h.err_at = now; }   // 처음 실패할 때만 기록 (1시간마다 다시 시도)
      h.err = why;
    }
    h.try_at = now;
  }
  const stmts = [env.DB.prepare("INSERT OR REPLACE INTO summary (key, data, at) VALUES ('holidays', ?1, ?2)").bind(JSON.stringify(h), now)];
  for (const e of events) stmts.push(env.DB.prepare("INSERT INTO events (at, kind, data) VALUES (?1, 'holiday', ?2)").bind(now, JSON.stringify(e)));
  await env.DB.batch(stmts);
}
/** 관계자 점검 칸 맨 위에 계속 보여 줄 알림 (공휴일 인증키) */
function holidayNotices(env, h, now) {
  const out = [], left = holidayKeyLeft(env, now), how = "공공데이터포털 → 마이페이지 → 활용신청 현황 → 한국천문연구원_특일 정보 → 연장 신청";
  if (!env.HOLIDAY_KEY) out.push("공휴일 인증키(HOLIDAY_KEY)가 서버에 없어 회원 화면에 공휴일 표시가 나오지 않습니다.");
  else if (left != null && left < 0) out.push(`공휴일 인증키 사용 기간이 ${env.HOLIDAY_KEY_UNTIL}에 끝났습니다. 공휴일 표시가 나오지 않을 수 있습니다. ${how} 뒤 HOLIDAY_KEY_UNTIL을 새 날짜로 바꾸세요.`);
  else if (left != null && left <= HOLIDAY_WARN_DAYS) out.push(`공휴일 인증키 사용 기간이 ${env.HOLIDAY_KEY_UNTIL}에 끝납니다 (${left}일 남음). ${how} 뒤 HOLIDAY_KEY_UNTIL을 새 날짜로 바꾸세요.`);
  if (env.HOLIDAY_KEY && h.err && now - (h.err_at || now) >= 86400)
    out.push(`공휴일 목록을 ${h.ok_at ? kstTime(h.ok_at) + " 뒤로" : "아직"} 받지 못했습니다 (${h.err}). ${Object.keys(h.days || {}).length ? "회원 화면은 전에 받은 목록으로 표시합니다." : "회원 화면에 공휴일 표시가 나오지 않습니다."}`);
  return out;
}
const MAX_BODY = 4096;

// 불 꺼짐 사이에 끼인 연결 끊김·시작 중·종료·소식 없음이 한 번에 이만큼 이하면 같은 꺼짐으로 이어 본다 (2026-12-08 사용자 요청:
// 밤새 꺼져 있는데 아침 연결 끊김 뒤 "08:15부터"로 바뀌었음. 실제로는 전날 22:55부터)
const DARK_JOIN = 30 * 60;
/**
 * 지금(now) 불 꺼짐이 됐을 때, 이 꺼짐이 처음 시작된 시각. events의 상태 변화를 최근부터 거꾸로 본다.
 * 그 사이 불이 켜져 있었으면(ok·slow) 거기서 멈추고, 끼인 구간이 DARK_JOIN을 넘어도 멈춘다 (그동안 켜졌다 꺼졌을 수 있다).
 * away0: 지금 막 끝난 '소식 없음' 길이 (그 기록은 아직 events에 없다)
 */
async function darkStart(env, now, away0) {
  const { results } = await env.DB.prepare(
    "SELECT at, kind, data FROM events WHERE kind IN ('state', 'gap') AND at > ?1 ORDER BY at DESC, id DESC LIMIT 300"
  ).bind(now - 3 * 86400).all();
  let since = now, end = now, away = away0, silentIn = 0;   // end: 보고 있는 구간의 끝, silentIn: 그 구간 안의 소식 없음
  for (const e of results) {
    const d = JSON.parse(e.data || "{}");
    if (e.kind === "gap") { silentIn += Math.max(0, (d.to ?? e.at) - e.at); continue; }
    if (d.to === "ok" || d.to === "slow") break;
    if (d.to === "dark") {
      if (away > DARK_JOIN || silentIn > DARK_JOIN) break;
      since = e.at; away = 0;
    } else {
      away += end - e.at;
      if (away > DARK_JOIN) break;
    }
    silentIn = 0; end = e.at;
  }
  return since;
}
// ok: 숫자 / dark: 불 꺼짐(적외선 흑백) / starting: 시작 중 / disconnected: 카메라 문제(reason에 원인)
// slow: 사람 세기 지연 / stopped: 정상 종료 / error: 시작 실패·오류 종료
const STATUSES = new Set(["ok", "dark", "disconnected", "starting", "slow", "stopped", "error"]);
const KST = "'+9 hours'";      // 분석은 한국 시간 기준

// 집계 단위별 묶는 기준 (SQLite, 한국 시간)
const T = `start, 'unixepoch', ${KST}`;
const UNITS = {
  slot: "start",                                                // 10분 칸 그대로 (UTC 초)
  hour: `strftime('%Y-%m-%d %H:00', ${T})`,
  day: `strftime('%Y-%m-%d', ${T})`,
  week: `date(${T}, '-6 days', 'weekday 1')`,                 // 그 주 월요일
  month: `strftime('%Y-%m', ${T})`,
  quarter: `strftime('%Y', ${T}) || '-Q' || ((CAST(strftime('%m', ${T}) AS INTEGER) + 2) / 3)`,
  half: `strftime('%Y', ${T}) || '-H' || ((CAST(strftime('%m', ${T}) AS INTEGER) + 5) / 6)`,
  year: `strftime('%Y', ${T})`,
  weekday_hour: `strftime('%w', ${T}) || ' ' || strftime('%H', ${T})`, // 0=일요일
  hour_of_day: `strftime('%H', ${T})`,                                  // 기간 전체의 시간대별
  weekday: `strftime('%w', ${T})`,                                      // 기간 전체의 요일별
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",   // 다른 홈페이지 스크립트도 읽을 수 있게 (읽기 전용)
    },
  });
}

function text(body, status) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** 토큰 비교 (걸리는 시간으로 토큰을 알아낼 수 없게) */
function tokenOk(header, token) {
  if (!token) return false;
  const a = new TextEncoder().encode(header || "");
  const b = new TextEncoder().encode(`Bearer ${token}`);
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const code = (v, n = 16) => (typeof v === "string" && new RegExp(`^[a-z0-9]{1,${n}}$`).test(v) ? v : null);
const label = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, "").slice(0, n) : null);
const DIAG_KEYS = ["up", "run_s", "fps", "ms", "sat", "bri", "cpu", "mem", "fail"];
const PREV_ENDS = new Set(["clean", "crash", "error", "unclean"]);

/** 받은 값이 올바르면 정리한 값, 아니면 null. 모르는 항목은 버린다. */
function validate(d) {
  if (!d || typeof d !== "object" || !STATUSES.has(d.status)) return null;
  let count = null;
  if (d.status === "ok") {
    count = int(d.count, 0, 200);
    if (count === null) return null;
  }
  const diag = {};
  if (d.diag && typeof d.diag === "object") for (const k of DIAG_KEYS) diag[k] = num(d.diag[k]);
  const prev = d.prev && typeof d.prev === "object" && PREV_ENDS.has(d.prev.end)
    ? { end: d.prev.end, gap: int(d.prev.gap, 0, 1e9) ?? 0 } : null;
  const failing = d.failing && typeof d.failing === "object"
    ? { ago: int(d.failing.ago, 0, 1e9) ?? 0, n: int(d.failing.n, 0, 1e9) ?? 0, why: code(d.failing.why, 12) || "network",
        whys: Array.isArray(d.failing.whys) ? d.failing.whys.map((w) => code(w, 12)).filter(Boolean).slice(0, 8) : [] } : null;
  return {
    count, status: d.status, reason: code(d.reason),
    age: int(d.age, 0, 86400) ?? 0, run: code(d.run), seq: int(d.seq, 0, 1e12),
    pc: label(d.pc, 40), v: label(d.v, 20), diag, prev, failing,
  };
}

// ---------- 상태·원인을 사람이 읽는 글로 ----------
const STALE_SEC = 120;   // 2분 넘게 소식이 없으면 "확인할 수 없음"
const NUMBER_MAX_AGE = 60;   // 숫자는 센 지 60초가 넘으면 보여 주지 않는다 (2026-12-06 C2 시험: 프로그램이 죽은 뒤 74초 지난 숫자가 '정상'으로 보임)
const POST_EVERY_SEC = 15;     // 탁구장 PC 전송 주기 (config.json의 post_every)

/** 카메라 문제 원인: [고장 지점, 짧은 이름, 관계자 문구(확인할 곳)] */
const CAMERA_REASONS = {
  timeout: ["녹화기", "녹화기 응답 없음", "녹화기에 접속할 수 없습니다. 녹화기 전원과 탁구장 인터넷을 확인하세요. 녹화기 주소(공인 IP)가 바뀌었을 수도 있습니다."],
  noreply: ["녹화기", "녹화기 응답 없음", "녹화기에 접속은 되지만 영상 요청에 답이 없습니다. 녹화기를 다시 켜 보세요."],
  unreachable: ["녹화기", "녹화기로 가는 길 없음", "탁구장 PC에서 녹화기 주소로 갈 수 없습니다. PC 인터넷을 확인하세요."],
  dns: ["녹화기", "녹화기 주소 이름 오류", "녹화기 주소의 이름을 찾을 수 없습니다. PC 인터넷과 config.json의 rtsp_url을 확인하세요."],
  refused: ["녹화기", "녹화기 포트 닫힘", "녹화기에는 닿지만 영상(RTSP) 포트가 닫혀 있습니다. 녹화기 설정의 RTSP 포트와 config.json의 rtsp_url을 확인하세요."],
  auth: ["영상 받기", "녹화기 로그인 실패", "녹화기 아이디·비밀번호가 맞지 않습니다. config.json의 rtsp_user, rtsp_password를 확인하세요."],
  notfound: ["영상 받기", "채널 주소 틀림", "카메라 채널 주소가 틀렸습니다. config.json의 rtsp_url(…/live_04)을 확인하세요."],
  decode: ["영상 받기", "영상 열기 실패", "녹화기는 정상으로 답하지만 PC가 영상을 열지 못했습니다. 계속되면 PC를 다시 시작하세요."],
  stalled: ["녹화기", "영상 멈춤", "녹화기와 연결은 됐지만 영상이 오지 않습니다. 자동으로 다시 연결하는 중입니다."],
  dropped: ["녹화기", "연결 끊김", "녹화기 연결이 끊겼습니다. 자동으로 다시 연결하는 중입니다."],
  frozen: ["카메라", "화면 멈춤", "같은 화면만 계속 옵니다. 카메라 신호가 없는 것 같습니다. 카메라 전원과 선을 확인하세요."],
  blank: ["카메라", "카메라 신호 없음", "단색 화면만 옵니다. 카메라 신호가 없는 것 같습니다. 카메라 전원과 선을 확인하세요."],
  connecting: ["녹화기", "연결 중", "녹화기에 연결하는 중입니다."],
};
const cameraReason = (r) => CAMERA_REASONS[r] || (r && /^rtsp\d+$/.test(r)
  ? ["영상 받기", `녹화기 오류 ${r.slice(4)}`, `녹화기가 오류(${r.slice(4)})로 답했습니다. 녹화기를 다시 켜 보세요.`]
  : ["녹화기", "원인 모름", "녹화기 영상을 받지 못하고 있습니다. 자동으로 다시 연결하는 중입니다."]);

/** 상태의 짧은 이름 (상태 변화 기록용) */
function stateName(status, reason) {
  return {
    ok: "정상", dark: "불 꺼짐", starting: "연결 중", slow: "분석 지연", stopped: "측정 안 함(정상 종료)",
    error: reason === "model" ? "시작 실패(모델)" : "오류로 종료",
    disconnected: `카메라 문제: ${cameraReason(reason)[1]}`, silent: "소식 없음",
  }[status] || status;
}

const GAP_CAUSES = {
  net: "PC 인터넷 끊김 (PC는 켜져 있었음)",
  pcoff: "PC가 꺼졌거나 다시 시작됨 (전원 차단·재부팅·업데이트 추정, 정상 종료 기록 없음)",
  killed: "프로그램이 정상 종료 없이 끝났다가 다시 시작됨 (강제 종료 추정)",
  crash: "프로그램 오류로 종료된 뒤 다시 시작됨",
  clean: "프로그램을 정상 종료했지만 종료 알림이 서버에 닿지 않음",
  hang: "프로그램이 멈춰 있었음 (PC 잠자기 또는 응답 없음)",
  unknown: "원인 모름",
};
const SEND_FAIL = { http401: "토큰 불일치(401)", http403: "Cloudflare 차단(403)", http429: "요청 한도 초과(429)",
  timeout: "응답 시간 초과", network: "네트워크 연결 실패" };
const sendFail = (w) => SEND_FAIL[w] || (/^http5\d\d$/.test(w) ? `서버 오류(${w.slice(4)})` : w);
const PREV_END = { clean: "정상 종료", crash: "오류로 종료", error: "시작 실패", unclean: "기록 없이 끊김" };

async function receive(request, env, ctx) {
  if (!tokenOk(request.headers.get("Authorization"), env.API_TOKEN)) return text("unauthorized", 401);
  const len = Number(request.headers.get("Content-Length") || "0");
  if (len > MAX_BODY) return text("too large", 413);
  const body = await request.text();
  if (!body || body.length > MAX_BODY) return text("bad size", 400);
  let d;
  try {
    d = validate(JSON.parse(body));
  } catch {
    d = null;
  }
  if (!d) return text("bad data", 400);

  // 시각은 PC 시계가 아니라 서버 시계로 (PC 시계가 틀려도 "2분 넘게 소식 없음" 판단이 정확)
  const now = Math.floor(Date.now() / 1000);
  const p = await env.DB.prepare("SELECT * FROM latest WHERE id = 1").first();
  // 같은 실행에서 순번이 거꾸로 온 값은 늦게 도착한 옛 상태다 (예: 종료 알림 뒤에 도착한 이전 상태)
  if (p && d.run && p.run === d.run && d.seq != null && p.seq != null && d.seq <= p.seq) return new Response(null, { status: 204 });

  const events = [];
  const gap = p ? now - p.updated : 0;
  const silent = p && gap >= STALE_SEC && !["stopped", "error"].includes(p.status);
  const newRun = d.run && (!p || p.run !== d.run);
  // 두 대가 번갈아 보냄: 바로 전 실행으로 되돌아왔는데 그 사이가 짧다
  const alternating = p && newRun && d.run === p.prev_run && gap < 60 && p.status !== "stopped";
  let conflictAt = p?.conflict_at ?? null;
  if (alternating && (!conflictAt || now - conflictAt > 600)) {
    events.push([now, "conflict", { a: p.pc, b: d.pc }]);
  }
  if (alternating) conflictAt = now;

  // 1) 2분 넘게 소식이 없다가 다시 왔으면 그 구간과 원인을 기록한다
  if (silent) {
    let cause = "unknown";
    if (d.failing && d.failing.ago >= gap - 60) cause = "net";
    else if (newRun && d.prev) {
      if (d.prev.end === "crash") cause = "crash";
      else if (d.prev.end === "clean") cause = "clean";
      else if (d.diag.up != null && d.diag.up < gap) cause = "pcoff";
      else cause = "killed";
    } else if (!newRun && d.run) cause = "hang";
    events.push([p.updated, "gap", { to: now, cause, why: cause === "net" ? d.failing.why : null, whys: cause === "net" ? d.failing.whys : null }]);
  }
  // 보내기 실패가 있었는데 '소식 없음' 구간으로 기록되지 않았으면 (2분 안이었거나 직전이 종료 상태) 따로 기록
  if (d.failing && d.failing.n > 0 && !(silent && d.failing.ago >= gap - 60)) {
    events.push([now - d.failing.ago, "sendfail", { to: now, n: d.failing.n, whys: d.failing.whys.length ? d.failing.whys : [d.failing.why] }]);
  }
  // 2) 새 실행 시작 (두 대가 번갈아 보내는 경우는 제외)
  if (newRun && !alternating && d.run !== p?.prev_run) {
    events.push([now, "start", { pc: d.pc, v: d.v, prev: d.prev, up: d.diag.up }]);
  }
  // 3) 상태가 바뀌면 한 줄 (두 대가 번갈아 보내는 동안은 생략)
  const same = p && p.status === d.status && (p.reason || null) === d.reason;
  if (!alternating && (!p || !same || silent)) {
    events.push([now, "state", { from: p ? (silent ? "silent" : p.status) : null, fromReason: p && !silent ? p.reason : null, to: d.status, reason: d.reason }]);
  }

  let since = p && p.status === d.status && !silent && p.since ? p.since : now;
  // 불 꺼짐으로 돌아왔는데 그 사이가 잠깐의 연결 끊김·다시 시작뿐이면 처음 꺼진 시각을 이어 쓴다
  if (p && d.status === "dark" && since === now) since = await darkStart(env, now, silent ? gap : 0);
  const ok = d.status === "ok";
  const stmts = [
    env.DB.prepare(
      `INSERT OR REPLACE INTO latest (id, count, status, updated, since, last_ok_count, last_ok_at, reason, measured,
         run, seq, pc, v, diag, prev_run, conflict_at)
       VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`
    ).bind(d.count, d.status, now, since, ok ? d.count : p?.last_ok_count ?? null, ok ? now : p?.last_ok_at ?? null,
      d.reason, now - d.age, d.run, d.seq, d.pc, d.v, JSON.stringify(d.diag),
      newRun ? (p?.run ?? null) : (p?.prev_run ?? null), conflictAt),
  ];
  const slot = now - (now % SLOT_SEC);
  if (ok) {
    stmts.push(env.DB.prepare(
      `INSERT INTO slots (start, n, sum, max, min) VALUES (?1, 1, ?2, ?2, ?2)
       ON CONFLICT(start) DO UPDATE SET n = n + 1, sum = sum + ?2,
         max = MAX(COALESCE(max, ?2), ?2), min = MIN(COALESCE(min, ?2), ?2)`).bind(slot, d.count));
  } else if (d.status === "disconnected" || d.status === "dark") {
    const col = d.status === "dark" ? "dark" : "down";
    stmts.push(env.DB.prepare(
      `INSERT INTO slots (start, ${col}) VALUES (?1, 1) ON CONFLICT(start) DO UPDATE SET ${col} = ${col} + 1`).bind(slot));
  }
  for (const [at, kind, data] of events) {
    stmts.push(env.DB.prepare("INSERT INTO events (at, kind, data) VALUES (?1, ?2, ?3)").bind(at, kind, JSON.stringify(data)));
  }
  if (newRun) stmts.push(env.DB.prepare("DELETE FROM events WHERE at < ?1").bind(now - 90 * 86400));   // 90일 지난 기록 정리
  await env.DB.batch(stmts);
  // 10분 칸이 바뀌면 회원 통계를 새로 계산해 둔다 (요일×시간대는 시간이 바뀔 때만). 응답은 기다리지 않는다
  const prevAt = p ? p.updated : 0;
  if (Math.floor(now / SLOT_SEC) !== Math.floor(prevAt / SLOT_SEC)) {
    const heat = Math.floor(now / 3600) !== Math.floor(prevAt / 3600);
    ctx.waitUntil(refreshSummary(env, now, heat).catch((e) => console.error("summary", e)));
  }
  return new Response(null, { status: 204 });
}

async function current(env) {
  const r = await env.DB.prepare(
    "SELECT count, status, reason, updated, since, measured, last_ok_count, last_ok_at FROM latest WHERE id = 1").first();
  const { last_ok_count, last_ok_at, ...row } = r || { count: null, status: "nodata", updated: 0 };
  const last = r ? await lastSeen(env, r, Math.floor(Date.now() / 1000)) : null;
  return json({ ...row, ...(last ? { last } : {}), ...poll(env) });
}

/**
 * 지금 인원을 모를 때 작은 설명에 덧붙일 마지막 상태 (사용자 결정 2026-12-16): "22:19에는 6명이었어요." / "22:50에는 불이 꺼져 있었어요."
 * 지금 숫자로 착각하지 않게 큰 글씨에는 쓰지 않고, 한국 시간으로 날짜가 바뀌면 보여 주지 않는다. → { at, text } 또는 null
 */
async function lastSeen(env, row, now) {
  const stale = now - row.updated >= STALE_SEC;
  if (row.status === "ok" && !stale && now - (row.measured || row.updated) < NUMBER_MAX_AGE) return null;   // 정상
  if (row.status === "starting" && !stale) return null;
  if (row.status === "dark" && !stale) return null;
  const today = now - ((now + 9 * 3600) % 86400);   // 오늘 0시 (한국 시간)
  let at = row.last_ok_at || 0, dark = false;
  if (row.status === "dark") { at = row.updated; dark = true; }
  else if (row.status !== "ok") {                   // 마지막으로 센 뒤에 불이 꺼졌으면 그쪽이 마지막 상태다
    const e = await env.DB.prepare(
      `SELECT MAX(at) AS at FROM events WHERE kind = 'state' AND at >= ?1
         AND (json_extract(data, '$.from') = 'dark' OR json_extract(data, '$.to') = 'dark')`).bind(Math.max(at, today)).first();
    if (e?.at) { at = e.at; dark = true; }
  }
  if (at < today || (!dark && row.last_ok_count == null)) return null;
  return { at, text: `${kstTime(at)}에는 ${dark ? "불이 꺼져 있었어요" : `${row.last_ok_count}명이었어요`}.` };
}

/** UTC 초 → 한국 시각 글자 (요청을 받은 때 기준). 오늘이면 "17:45", 어제면 "어제 17:45", 그 전이면 "12월 5일 17:45" */
function kstTime(sec) {
  const d = new Date(sec * 1000 + 9 * 3600e3), today = new Date(Date.now() + 9 * 3600e3);
  const hm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const day = (x) => x.toISOString().slice(0, 10);
  if (day(d) === day(today)) return hm;
  if (day(d) === day(new Date(today.getTime() - 86400e3))) return `어제 ${hm}`;
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${hm}`;
}

/** 걸린 시간 글자: "5분", "2시간 10분", "3일" */
function dur(sec) {
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))}분`;
  if (sec < 86400) { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return m ? `${h}시간 ${m}분` : `${h}시간`; }
  return `${Math.floor(sec / 86400)}일`;
}

const WD = ["일", "월", "화", "수", "목", "금", "토"];

/**
 * 회원에게 보여 줄 지금 상태 (docs/TEST.md 4-1).
 * { ok, state(큰 글씨), line(설명 한 줄), age(ok일 때 몇 초 전에 센 숫자), details[] }
 * 측정하지 못할 때 큰 글씨에는 상태만 쓴다 (사용자 요청 2026-12-06). 마지막 상태는 설명 한 줄에 시각과 함께 덧붙인다 (lastSeen).
 */
async function sentence(env, withUsual = false) {
  const place = env.PLACE_NAME || "탁구장";
  const q = [env.DB.prepare("SELECT count, status, reason, updated, since, measured, last_ok_count, last_ok_at FROM latest WHERE id = 1")];
  if (withUsual) q.push(env.DB.prepare("SELECT data FROM summary WHERE key = 'heat'"),
                      env.DB.prepare(`SELECT temp, precip, code, at, (SELECT y.temp FROM weather y WHERE y.hour = w.hour - 86400) AS yday
                                      FROM weather w ORDER BY hour DESC LIMIT 1`),   // yday: 어제 같은 시각 기온
                      env.DB.prepare("SELECT data FROM summary WHERE key = 'holidays'"));
  const [r0, r1, r2, r3] = await env.DB.batch(q);
  const row = r0.results[0], heat = parse(r1?.results[0]?.data)?.rows || [];
  const now = Math.floor(Date.now() / 1000);
  const out = { ok: false, state: "기록 없음", line: "", last: "", age: 0, details: [], note: "", place, status: "nodata", reason: null };
  const w = r2?.results[0];
  if (w && now - w.at < WEATHER_MAX_AGE && w.temp != null)
    out.weather = { temp: w.temp, precip: w.precip, code: w.code, text: weatherText(w.code), at: w.at,
      diff: w.yday == null ? null : num(w.temp - w.yday) };   // 어제 같은 시각보다 몇 도 (기록이 없으면 null)
  const day = kstDate(now), name = parse(r3?.results[0]?.data)?.days?.[day];   // 오늘이 공휴일이면 이름 (목록이 없으면 빠질 뿐, 화면은 그대로)
  if (name) out.holiday = { day, name };
  if (!row) { out.line = `${place} 인원 기록이 아직 없어요.`; return out; }
  const { last_ok_count, last_ok_at, ...shown } = row;
  Object.assign(out, shown);
  const last = await lastSeen(env, row, now), tail = last ? ` ${last.text}` : "";

  const alive = now - row.updated < STALE_SEC;   // 탁구장 PC에서 2분 안에 소식이 왔는가
  const since = row.since || row.updated;
  const at = `(${kstTime(since)}부터)`;

  if (row.status === "stopped") {   // 프로그램이 종료를 알렸으면 그 뒤로 소식이 없는 게 정상
    out.state = "측정 안 함";
    out.line = `지금은 ${place} 인원을 세지 않고 있어요${at}.${tail}`;
  } else if (row.status === "error") {
    out.state = "확인 불가";
    out.line = `인원 세기 프로그램에 문제가 생겨 지금 인원을 알 수 없어요${at}.${tail}`;
  } else if (!alive || (row.status === "ok" && now - (row.measured || row.updated) >= NUMBER_MAX_AGE)) {
    out.state = "확인 불가"; out.status = "silent";
    // 마지막 소식이 곧 마지막 상태면 시각을 두 번 쓰지 않는다
    const news = last && kstTime(last.at) === kstTime(row.updated) ? "" : `(마지막 소식 ${kstTime(row.updated)})`;
    out.line = `탁구장 컴퓨터와 연결되지 않아 지금 인원을 알 수 없어요${news}.${tail}`;
  } else if (row.status === "ok") {
    const measured = row.measured || row.updated;
    out.ok = true; out.age = Math.max(0, now - measured); out.state = "정상";
    const t = kstTime(measured);
    // 평소: 최근 30일 같은 요일·같은 시간대 평균 (기록 20분 이상일 때만)
    const k = new Date((measured + 9 * 3600) * 1000), key = `${k.getUTCDay()} ${String(k.getUTCHours()).padStart(2, "0")}`;
    const u = heat.find((r) => r.key === key && r.minutes >= 20);
    if (u) out.usual = { avg: u.avg, minutes: u.minutes };
    if (row.count === 0) {
      out.line = `현재(${t}) ${place}엔 회원이 없습니다. (0명)`;
      out.details.push("카메라로 센 결과 0명입니다. 카메라에 보이지 않는 곳에 있는 사람은 세지 못합니다.");
    } else {
      out.line = `현재(${t}) ${place}엔 대략 ${row.count}명의 회원이 있습니다.`;
      out.details.push("카메라 영상으로 자동으로 센 숫자라 실제와 1~2명 다를 수 있습니다.");
    }
  } else if (row.status === "dark") {
    out.state = "불 꺼짐";
    out.line = `지금 ${place} 불이 꺼져 있어요${at}. 영업 시간이 아닌 것 같아요.`;
  } else if (row.status === "disconnected") {
    out.state = "확인 불가";
    out.line = `카메라 영상을 받지 못해 지금 인원을 알 수 없어요${at}.${tail}`;
  } else if (row.status === "slow") {
    out.state = "확인 불가";
    out.line = `인원 세기가 늦어지고 있어 지금 인원을 알 수 없어요${at}.${tail}`;
  } else {
    out.state = "확인 중";
    out.line = "인원 세기를 시작하는 중이에요. 1분 안에 표시돼요.";
  }
  return out;
}

/** 관계자 화면 "점검" 칸 (docs/TEST.md 4-2): 연결 고리, 원인과 확인할 곳, 진단 정보, 상태 변화 기록 */
async function adminStatus(env) {
  const now = Math.floor(Date.now() / 1000);
  const [row, ev] = await Promise.all([
    env.DB.prepare("SELECT * FROM latest WHERE id = 1").first(),
    env.DB.prepare("SELECT at, kind, data FROM events WHERE at >= ?1 ORDER BY at DESC, id DESC LIMIT 50").bind(now - 30 * 86400).all(),
  ]);
  const LINKS = ["카메라", "녹화기", "영상 받기", "사람 세기", "서버로 보내기", "서버"];
  const chain = Object.fromEntries(LINKS.map((n) => [n, { name: n, st: "unknown", note: "" }]));
  const set = (names, st, note = "") => names.forEach((n) => Object.assign(chain[n], { st, note }));
  chain["서버"].st = "ok";
  let cause = "", action = "", level = "ok";
  if (!row) {
    cause = "탁구장 PC에서 받은 기록이 아직 없습니다."; action = "탁구장 PC에서 프로그램을 켜세요."; level = "bad";
  } else {
    const age = now - row.updated, alive = age < STALE_SEC, since = row.since || row.updated;
    const during = now - since < 60 ? `${kstTime(since)}부터` : `${kstTime(since)}부터 ${dur(now - since)}째`;
    if (row.status === "stopped") {
      set(["영상 받기", "사람 세기", "서버로 보내기"], "off", "꺼짐");
      cause = `인원 세기 프로그램이 꺼져 있습니다 (${kstTime(since)}에 정상 종료).`;
      action = "탁구장 PC에서 프로그램을 다시 켜세요. PC를 다시 시작하면 자동으로 켜집니다."; level = "off";
    } else if (row.status === "error") {
      set(["사람 세기"], "bad", row.reason === "model" ? "시작 실패" : "오류");
      set(["서버로 보내기"], "ok");
      cause = row.reason === "model" ? `프로그램이 사람 검출 모델을 불러오지 못해 끝났습니다 (${kstTime(since)}).`
        : `프로그램이 오류로 끝났습니다 (${kstTime(since)}).`;
      action = row.reason === "model" ? "PC 인터넷을 확인하고 프로그램을 다시 켜세요 (처음 실행할 때 모델을 내려받습니다)."
        : "작업 스케줄러가 1분 뒤 다시 시작합니다. 계속되면 탁구장 PC의 logs 폴더 로그를 확인하세요.";
      level = "bad";
    } else if (!alive) {
      set(["서버로 보내기"], "bad", "소식 없음");
      cause = `탁구장 PC에서 ${kstTime(row.updated)} 이후 소식이 없습니다 (${dur(age)}째). PC 꺼짐, 프로그램 멈춤, PC 인터넷 끊김 중 하나입니다.`;
      action = "탁구장 PC 전원, 프로그램 창, PC 인터넷을 확인하세요. 다시 연결되면 무엇이 문제였는지 아래 기록에 남습니다.";
      level = "bad";
    } else {
      set(["서버로 보내기"], "ok");
      if (age >= 45) {   // 아직 2분은 안 됐지만 소식이 늦다 (회원 화면은 숫자를 숨김). 마지막 상태는 믿지 않는다
        set(["서버로 보내기"], "unknown", `${age}초째 소식 없음`);
        cause = `탁구장 PC 소식이 ${age}초째 없습니다. 2분이 넘으면 '소식 없음'으로 바뀝니다.`; level = "wait";
      } else if (row.status === "ok" || row.status === "dark") {
        set(["카메라", "녹화기", "영상 받기", "사람 세기"], "ok");
        if (row.status === "dark") { chain["카메라"].note = "불 꺼짐(흑백)"; chain["사람 세기"].note = "쉬는 중"; }
        cause = row.status === "ok" ? `정상입니다. 지금 ${row.count}명.` : `정상입니다. 탁구장 불이 꺼져 있어 사람 세기를 쉬고 있습니다 (${during}).`;
      } else if (row.status === "starting") {
        cause = "프로그램이 방금 켜져 녹화기에 연결하는 중입니다."; level = "wait";
      } else if (row.status === "slow") {
        set(["카메라", "녹화기", "영상 받기"], "unknown");
        set(["사람 세기"], "bad", "지연");
        cause = `사람 세기가 늦어지고 있습니다 (${during}).`;
        action = "PC가 버거우면 config.json의 interval을 늘리세요. 계속되면 프로그램을 다시 켜세요."; level = "bad";
      } else {   // disconnected
        const [where, short, act] = cameraReason(row.reason);
        // 고장 지점 앞뒤: 카메라 문제면 녹화기·영상 받기는 동작 중, 녹화기 문제면 카메라는 알 수 없고 영상 받기는 기다리는 중,
        // 영상 받기(설정) 문제면 녹화기는 응답했으므로 정상
        if (where === "카메라") set(["녹화기", "영상 받기"], "ok");
        if (where === "녹화기") set(["영상 받기"], "off", "기다리는 중");
        if (where === "영상 받기") set(["녹화기"], "ok");
        set([where], "bad", short);
        set(["사람 세기"], "off", "쉬는 중");
        cause = `카메라 영상을 받지 못하고 있습니다: ${short} (${during}).`; action = act; level = "bad";
      }
    }
  }
  const diag = row?.diag ? JSON.parse(row.diag) : {};
  if (diag.fail) chain["서버로 보내기"].note = chain["서버로 보내기"].note || `이번 실행 중 실패 ${diag.fail}번`;
  const conflict = row?.conflict_at && now - row.conflict_at < 120;
  if (conflict) {
    cause = "두 대의 PC가 같은 서버로 보내고 있습니다. 숫자가 섞입니다. " + cause;
    action = "한 대의 프로그램을 끄세요. " + action; level = "bad";
  }
  const events = ev.results.map((e) => ({ at: e.at, text: eventText(e.kind, JSON.parse(e.data || "{}"), e.at), kind: e.kind }));
  const notices = holidayNotices(env, await holidayData(env), now);
  return json({
    now, level, cause, action, notices, chain: LINKS.map((n) => chain[n]),
    pc: row?.pc, v: row?.v, updated: row?.updated, measured: row?.measured, status: row?.status, reason: row?.reason,
    diag, events, ...poll(env),   // 점검 칸도 지금 인원처럼 보고 있는 동안만 poll초마다, poll_for초 뒤 멈춘다
  });
}

function eventText(kind, d, at) {
  if (kind === "state") {
    const from = d.from ? stateName(d.from, d.fromReason) : "처음";
    return `${from} → ${stateName(d.to, d.reason)}`;
  }
  if (kind === "sendfail") {
    return `서버로 보내기 실패 ${kstTime(at)}~${kstTime(d.to)} (${d.n}번): ${(d.whys || []).map(sendFail).join(", ")}`;
  }
  if (kind === "gap") {
    const why = (d.whys && d.whys.length) ? `, ${d.whys.map(sendFail).join(", ")}` : d.why ? `, ${sendFail(d.why)}` : "";
    return `소식 없음 ${kstTime(at)}~${kstTime(d.to)} (${dur(d.to - at)}): ${GAP_CAUSES[d.cause] || d.cause}${why}`;
  }
  if (kind === "start") {
    const prev = d.prev ? `지난 실행: ${PREV_END[d.prev.end] || d.prev.end}` : "지난 실행 기록 없음";
    return `프로그램 시작 (${d.pc || "이름 없음"}, 버전 ${d.v || "?"}, PC 켜진 지 ${dur(d.up || 0)}). ${prev}`;
  }
  if (kind === "holiday") {
    if (d.expire) return `공휴일 인증키 사용 기간이 ${d.expire}에 ${d.left < 0 ? "끝났습니다" : `끝납니다 (${d.left}일 남음)`}. 공공데이터포털에서 연장 신청하세요`;
    return d.ok ? `공휴일 목록 다시 받음 (${d.n}일)` : `공휴일 목록 받기 실패: ${d.why}. ${d.had ? "회원 화면은 전에 받은 목록으로 표시" : "회원 화면에 공휴일 표시가 나오지 않음"}`;
  }
  if (kind === "conflict") return `두 대가 같은 서버로 보내고 있음 (${d.a || "?"}, ${d.b || "?"})`;
  return kind;
}

function serverErrorPage() {
  return new Response(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>확인 불가</title></head>
<body style="font-family:system-ui,sans-serif;padding:32px;line-height:1.6"><h2>인원 서버에 문제가 생겼어요</h2>
<p>지금 인원을 확인할 수 없어요. 잠시 뒤 다시 열어 주세요.</p><button onclick="location.reload()">다시 시도</button></body></html>`,
    { status: 500, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function sentencePage(env) {
  const s = await sentence(env), place = esc(env.PLACE_NAME || "탁구장"), p = poll(env);
  const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${place} 현재 인원</title>
<link rel="icon" href="/icons/icon-192.png">
<meta property="og:title" content="${place} 현재 인원">
<meta property="og:description" content="${esc(s.line + (s.last ? " " + s.last : ""))}">
<meta name="description" content="${esc(s.line + (s.last ? " " + s.last : ""))}">
<style>
  :root { color-scheme: light dark; --bg:#f9f9f9; --fg:#191919; --sub:#666; --link:#2370cd; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111418; --fg:#eef1f4; --sub:#9aa3ad; --link:#84b9f3; } }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:var(--bg); color:var(--fg);
         font-family:system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif; padding:24px; box-sizing:border-box; }
  main { max-width:640px; }
  p.line { font-size:clamp(22px, 5.5vw, 34px); line-height:1.5; font-weight:600; margin:0 0 16px; word-break:keep-all; }
  p.age { font-size:16px; line-height:1.6; margin:0 0 8px; word-break:keep-all; }
  p.sub { font-size:15px; color:var(--sub); line-height:1.6; margin:0 0 28px; word-break:keep-all; }
  nav { font-size:14px; display:flex; gap:18px; }
  a { color:var(--link); text-decoration:none; }
</style>
</head>
<body>
<main>
  <p class="line">${esc(s.line)}</p>
  ${s.last ? `<p class="age"><b>${esc(s.last)}</b></p>` : ""}
  ${s.ok ? `<p class="age">약 <b id="age">${s.age}</b>초 전에 센 숫자입니다. </p>` : ""}
  <p class="sub">${s.details.map(esc).join(" ")}${s.note ? `<br>${esc(s.note)}` : ""}${s.ok ? `<br>숫자는 ${POST_EVERY_SEC}초마다 들어오고, 이 페이지는 보고 있는 동안 ${p.poll}초마다 새로고침됩니다(${Math.round(p.poll_for / 60)}분 뒤 멈춤).` : ""}</p>
  <p class="sub" id="stopped" hidden>${Math.round(p.poll_for / 60)}분이 지나 자동 새로고침을 멈췄어요. <a href="/now">지금 인원 다시 보기</a></p>
  <nav><a href="/">지금 인원</a><a href="/stats">통계 보기</a><a href="/card">숫자로 크게 보기</a></nav>
</main>
<script>
  // 열어 둔 동안에도 '몇 초 전'이 올라가게 (서버가 계산한 값 + 페이지를 연 뒤 지난 시간)
  const base = ${s.age}, opened = Date.now(), el = document.getElementById("age");
  if (el) setInterval(() => { el.textContent = base + Math.floor((Date.now() - opened) / 1000); }, 1000);
  // 보고 있는 동안만 새로고침하고, 처음 연 뒤 poll_for초가 지나면 멈춘다 (Cloudflare 무료 한도). 멈추면 숫자를 지운다
  const EVERY = ${p.poll} * 1000, FOR = ${p.poll_for} * 1000;
  let first = Number(sessionStorage.getItem("nowFirst")) || 0;
  if (!first || Date.now() - first > FOR + EVERY * 2) { first = Date.now(); sessionStorage.setItem("nowFirst", first); }
  let timer = 0;
  function stop() {
    document.querySelectorAll("p.line, p.age, p.sub:not(#stopped)").forEach((e) => (e.hidden = true));
    document.getElementById("stopped").hidden = false;
  }
  function plan() {
    clearTimeout(timer);
    if (document.hidden) return;
    const left = first + FOR - Date.now();
    timer = left > EVERY ? setTimeout(() => location.reload(), EVERY) : setTimeout(stop, Math.max(0, left));
  }
  document.getElementById("stopped").querySelector("a").addEventListener("click", () => sessionStorage.removeItem("nowFirst"));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return clearTimeout(timer);
    sessionStorage.removeItem("nowFirst"); location.reload();   // 다시 보면 바로 새로 받고 10분을 다시 센다
  });
  plan();
</script>
</body>
</html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function sentenceText(env) {
  const s = await sentence(env);
  return new Response(s.line + (s.last ? " " + s.last : "") + "\n", {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
  });
}

/** 'YYYY-MM-DD'(한국 날짜) → 그날 0시의 UTC 초 */
function kstDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return null;
  const t = Date.parse(`${s}T00:00:00+09:00`);
  return Number.isNaN(t) ? null : t / 1000;
}

async function aggregate(env, key, from, to) {
  const { results } = await env.DB.prepare(
    `SELECT ${key} AS key,
            ROUND(1.0 * SUM(sum) / SUM(n), 1) AS avg,
            MAX(max) AS max,
            MIN(min) AS min,
            ROUND(SUM(n) * 15 / 60.0) AS minutes,    -- 데이터가 있던 시간(분, 15초 간격 기준)
            SUM(down) AS down,
            SUM(dark) AS dark
     FROM slots WHERE start >= ?1 AND start < ?2
     GROUP BY key ORDER BY key`
  ).bind(from, to).all();
  return results;
}

async function stats(url, env) {
  const unit = url.searchParams.get("unit") || "day";
  const key = UNITS[unit];
  if (!key) return json({ error: `unit은 ${Object.keys(UNITS).join(", ")} 중 하나` }, 400);
  const now = Math.floor(Date.now() / 1000);
  const from = kstDay(url.searchParams.get("from")) ?? now - 90 * 86400;   // 기본: 최근 90일
  const to = (kstDay(url.searchParams.get("to")) ?? now) + 86400;          // to 날짜 포함
  return json({ unit, timezone: "Asia/Seoul", rows: await aggregate(env, key, from, to) });
}

/** 한국 날짜 'YYYY-MM-DD' (UTC 초 → 글자) */
const kstDate = (sec) => new Date((sec + 9 * 3600) * 1000).toISOString().slice(0, 10);

/**
 * 회원 통계를 미리 계산해 summary에 둔다. 탁구장 PC가 보낼 때 10분 칸이 바뀌면 부른다 (receive).
 *   today: 오늘 다 찬 10분 칸들 (지금 칸은 아직 차는 중이라 뺀다)   최대 144줄 읽음
 *   heat : 최근 30일 요일×시간대 (heat=true일 때만, 1시간마다)        최대 4,320줄 읽음
 * 회원이 통계를 열 때는 이 표의 한두 줄만 읽는다 (예전에는 열 때마다 최대 4,464줄).
 */
async function refreshSummary(env, now, heat) {
  const cut = now - (now % SLOT_SEC), day = kstDate(now), day0 = kstDay(day);
  const put = (key, data) => env.DB.prepare("INSERT OR REPLACE INTO summary (key, data, at) VALUES (?1, ?2, ?3)")
    .bind(key, JSON.stringify(data), cut);
  const stmts = [put("today", { day, rows: await aggregate(env, UNITS.slot, day0, cut) })];
  if (heat) stmts.push(put("heat", { rows: await aggregate(env, UNITS.weekday_hour, day0 - 29 * 86400, cut) }));
  await env.DB.batch(stmts);
}

// ---------- 날씨와 인원 (회원 통계) ----------
// 하루 한 번(날씨 예약 실행 때 날짜가 바뀌었으면) 어제까지의 기록 전체로 계산해 summary 'weather'에 둔다.
// 읽는 양: slots 전체 + 시간마다 weather 1줄 (1년이면 약 6만 줄, 하루 한 번). 회원은 계산 결과 1줄만 읽는다.
const WX_MIN_MINUTES = 20;   // 한 시간에 숫자를 센 시간이 20분 이상인 시간만 비교에 쓴다
const WX_MIN_HOURS = 5;      // 비교한 시간이 이보다 적으면 % 숫자를 보여 주지 않는다 (기록이 아직 적음)
const WX_DAYS = 30;          // 날짜별 그래프: 어제까지 최근 30일
/** 날씨 코드 → 맑음·흐림(clear) / 비(rain) / 눈(snow). 안개는 맑음·흐림에 넣는다 */
const wxSky = (c) => (c == null ? null : (c >= 71 && c <= 77) || c === 85 || c === 86 ? "snow"
  : (c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95 ? "rain" : "clear");
const WX_SKY = [["clear", "맑음·흐림"], ["rain", "비"], ["snow", "눈"]];
const WX_TEMP = [[-99, 0, "영하"], [0, 10, "0~10°C"], [10, 20, "10~20°C"], [20, 30, "20~30°C"], [30, 99, "30°C 이상"]];

/**
 * days  : 날짜별 평균 인원·그 시간들의 평균 기온·비/눈 여부 (최근 30일)
 * groups: 날씨·기온대별로 "평소보다 몇 % 많았나". 평소 = 같은 요일·같은 시간대의 '다른 날' 평균.
 *         요일·시간대마다 원래 붐비는 정도가 달라서, 그냥 평균을 비교하면 비가 언제 왔느냐에 따라 결과가 바뀐다.
 *         자기 자신을 평소에 넣으면 비교가 0%로 끌려가므로 뺀다. 같은 요일·시간대 기록이 다른 날에 없으면 비교에서 빠진다.
 */
async function weatherSummary(env, now) {
  const cut = kstDay(kstDate(now));   // 오늘 0시: 다 지난 날만
  const { results } = await env.DB.prepare(
    `SELECT h.hour AS hour, h.s AS s, h.n AS n, w.temp AS temp, w.code AS code
     FROM (SELECT start - start % 3600 AS hour, SUM(sum) AS s, SUM(n) AS n FROM slots WHERE start < ?1 AND n > 0 GROUP BY hour) h
     LEFT JOIN weather w ON w.hour = h.hour ORDER BY h.hour`).bind(cut).all();
  const rows = results.map((r) => {
    const k = new Date((r.hour + 9 * 3600) * 1000);
    return { ...r, avg: r.s / r.n, wh: k.getUTCDay() * 24 + k.getUTCHours(), day: kstDate(r.hour), sky: wxSky(r.code) };
  });

  // 날짜별 (숫자를 센 시간 전부)
  const from = cut - WX_DAYS * 86400, byDay = new Map();
  for (const r of rows) {
    if (r.hour < from) continue;
    const d = byDay.get(r.day) || { day: r.day, s: 0, n: 0, ts: 0, tn: 0, sky: null };
    d.s += r.s; d.n += r.n;
    if (r.temp != null) { d.ts += r.temp; d.tn += 1; }
    if (r.sky === "snow" || (r.sky === "rain" && d.sky !== "snow")) d.sky = r.sky;
    byDay.set(r.day, d);
  }
  const days = [...byDay.values()].map((d) => ({ day: d.day, avg: Math.round((d.s / d.n) * 10) / 10,
    minutes: Math.round((d.n * 15) / 60), temp: d.tn ? Math.round((d.ts / d.tn) * 10) / 10 : null, sky: d.sky }));

  // 날씨·기온대별 비교 (기록이 20분 이상인 시간만)
  const hours = rows.filter((r) => (r.n * 15) / 60 >= WX_MIN_MINUTES);
  const by = new Map();
  for (const h of hours) { const o = by.get(h.wh) || { s: 0, c: 0 }; o.s += h.avg; o.c += 1; by.set(h.wh, o); }
  const groups = [
    ...WX_SKY.map(([key, name]) => ({ type: "sky", name, test: (h) => h.sky === key })),
    ...WX_TEMP.map(([lo, hi, name]) => ({ type: "temp", name, test: (h) => h.temp != null && h.temp >= lo && h.temp < hi })),
  ].map((g) => ({ ...g, act: 0, exp: 0, hours: 0 }));
  for (const h of hours) {
    const o = by.get(h.wh);
    if ((h.temp == null && h.code == null) || o.c < 2) continue;   // 날씨 기록이 없거나, 비교할 다른 날이 없음
    const usual = (o.s - h.avg) / (o.c - 1);
    for (const g of groups) if (g.test(h)) { g.act += h.avg; g.exp += usual; g.hours += 1; }
  }
  return {
    days, since: rows.length ? rows[0].day : null,
    groups: groups.filter((g) => g.type === "sky" || g.hours > 0).map((g) => ({
      type: g.type, name: g.name, hours: g.hours,
      diff: g.hours >= WX_MIN_HOURS && g.exp > 0 ? Math.round((g.act / g.exp - 1) * 100) : null,
    })),
  };
}
async function refreshWeatherSummary(env, now) {
  await env.DB.prepare("INSERT OR REPLACE INTO summary (key, data, at) VALUES ('weather', ?1, ?2)")
    .bind(JSON.stringify(await weatherSummary(env, now)), kstDay(kstDate(now))).run();   // at: 오늘 0시 (어제까지의 기록)
}
/** 날씨 예약 실행(1시간마다) 때 부른다. 오늘 아직 계산하지 않았으면 계산한다 (보통 0시 7분, 탁구장 PC가 꺼져 있어도 됨) */
async function dailyWeatherSummary(env) {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare("SELECT at FROM summary WHERE key = 'weather'").first();
  if (!row || row.at < kstDay(kstDate(now))) await refreshWeatherSummary(env, now);
}

/** 회원용: 오늘 10분 단위, 최근 30일 요일×시간대, 날씨와 인원 (미리 계산해 둔 것) */
async function publicStats(env) {
  const now = Math.floor(Date.now() / 1000);
  // 깨진 줄은 없는 것으로 보고 아래에서 다시 계산한다
  const read = async () => Object.fromEntries((await env.DB.prepare("SELECT key, data, at FROM summary WHERE key IN ('today', 'heat', 'weather')").all())
    .results.map((r) => [r.key, parse(r.data), r.at]).filter(([, v]) => v).map(([k, v, at]) => [k, { ...v, at }]));
  let s = await read();
  if (!s.today || !s.heat) { await refreshSummary(env, now, true); s = await read(); }   // 처음 한 번
  if (!s.weather) { await refreshWeatherSummary(env, now); s = await read(); }
  const today = s.today.day === kstDate(now) ? s.today.rows : [];   // 날짜가 바뀐 뒤 아직 새로 계산하지 않았으면 오늘 기록 없음
  return new Response(JSON.stringify({ timezone: "Asia/Seoul", day: kstDate(now), at: s.today.at, heat_at: s.heat.at, today, heat: s.heat.rows,
    weather: s.weather }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}

async function sha(s) { return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); }
async function adminOk(request, env) {
  if (!env.ADMIN_PASSWORD) return true;   // 비밀번호를 아직 정하지 않았으면 누구나 열림 (사용자 요청 2026-12-06)
  const h = request.headers.get("Authorization") || "";
  if (!h.startsWith("Basic ")) return false;
  let pass;
  try {
    const raw = new TextDecoder().decode(Uint8Array.from(atob(h.slice(6)), (c) => c.charCodeAt(0)));
    pass = raw.slice(raw.indexOf(":") + 1);
  } catch { return false; }
  return crypto.subtle.timingSafeEqual(await sha(pass), await sha(env.ADMIN_PASSWORD));
}
function askPassword(env) {
  return new Response("관계자 전용 페이지입니다. 비밀번호를 입력하세요.", {
    status: 401,
    headers: { "Content-Type": "text/plain; charset=utf-8", "WWW-Authenticate": 'Basic realm="staff", charset="UTF-8"' },
  });
}

function adminPage() {
  return new Response(ADMIN_PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export default {
  async scheduled(event, env, ctx) {   // 1시간마다 날씨 기록, 날짜가 바뀌었으면 '날씨와 인원' 계산
    ctx.waitUntil(fetchWeather(env).catch((e) => console.error("weather", e)));
    ctx.waitUntil(dailyWeatherSummary(env).catch((e) => console.error("weather summary", e)));
    ctx.waitUntil(refreshHolidays(env).catch((e) => console.error("holidays", e)));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const m = request.method;
    try {
      if (m === "POST" && pathname === "/api/count") return await receive(request, env, ctx);
      if (m !== "GET" && m !== "HEAD") return text("method not allowed", 405);
      // /, /stats, /card, /dash.*, /sw.js, /manifest.webmanifest, /icons/*는 정적 파일 (여기까지 오지 않음)
      if (pathname === "/now") return await sentencePage(env);
      if (pathname === "/now.txt") return await sentenceText(env);
      if (pathname === "/count.json") return await current(env);
      if (pathname === "/now.json") return json({ ...(await sentence(env, true)), ...poll(env) });
      if (pathname === "/public.json") return await publicStats(env);
      if (pathname === "/admin") return Response.redirect(`${url.origin}/admin/`, 301);
      if (pathname.startsWith("/admin/") || pathname === "/stats.json") {
        if (!(await adminOk(request, env))) return askPassword(env);
        if (pathname === "/admin/") return adminPage();
        if (pathname === "/admin/stats.json" || pathname === "/stats.json") return await stats(url, env);
        if (pathname === "/admin/status.json") return await adminStatus(env);
        return text("not found", 404);
      }
      if (pathname === "/healthz") return text("ok", 200);
      return text("not found", 404);
    } catch (e) {
      console.error(e);
      // 페이지를 열던 중이면 영어 오류 대신 안내 화면 (D1 장애 등)
      if ((request.headers.get("Accept") || "").includes("text/html")) return serverErrorPage();
      return text("server error", 500);
    }
  },
};
