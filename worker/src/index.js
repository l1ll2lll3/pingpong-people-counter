/**
 * 탁구장 현재 인원 - 받는 서버 (Cloudflare Workers + D1)
 *
 * 탁구장 PC(person_counter.py)가 15초마다 보내는 인원 숫자를 받아
 *   - latest: 지금 값 한 줄
 *   - slots : 10분 단위 집계 (평균·최대·최소, 나중에 주/월/분기/반기/년 분석용)
 * 에 저장하고, 인원 페이지와 숫자를 내보낸다. 영상이나 화면은 받지 않는다.
 *
 *   POST /api/count   탁구장 PC만 (Authorization: Bearer <API_TOKEN>)
 *   GET  /            인원 페이지 (web/index.html)
 *   GET  /stats       통계 그래프 페이지 (web/stats.html)
 *   GET  /count.json  {"count":4,"status":"ok","updated":<서버가 받은 시각>}
 *   GET  /stats.json  기간별 집계 ?unit=hour|day|week|month|quarter|half|year|weekday_hour|hour_of_day|weekday
 *                     &from=YYYY-MM-DD&to=YYYY-MM-DD
 *   GET  /healthz     상태 확인
 */
import PAGE from "../../web/index.html";
import STATS_PAGE from "../../web/stats.html";

const SLOT_SEC = 600;          // 10분
const MAX_BODY = 1024;
const STATUSES = new Set(["ok", "disconnected", "starting"]);
const KST = "'+9 hours'";      // 분석은 한국 시간 기준

// 집계 단위별 묶는 기준 (SQLite, 한국 시간)
const T = `start, 'unixepoch', ${KST}`;
const UNITS = {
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

/** 받은 값이 올바르면 {count, status}, 아니면 null */
function validate(d) {
  if (!d || typeof d !== "object" || !STATUSES.has(d.status)) return null;
  if (d.status !== "ok") return { count: null, status: d.status };
  const c = d.count;
  if (!Number.isInteger(c) || c < 0 || c > 200) return null;
  return { count: c, status: "ok" };
}

async function receive(request, env) {
  if (!tokenOk(request.headers.get("Authorization"), env.API_TOKEN)) return text("unauthorized", 401);
  const len = Number(request.headers.get("Content-Length") || "0");
  if (len > MAX_BODY) return text("too large", 413);
  const body = await request.text();
  if (!body || body.length > MAX_BODY) return text("bad size", 400);
  let data;
  try {
    data = validate(JSON.parse(body));
  } catch {
    data = null;
  }
  if (!data) return text("bad data", 400);

  // 시각은 PC 시계가 아니라 서버 시계로 (PC 시계가 틀려도 "2분 넘게 소식 없음" 판단이 정확)
  const now = Math.floor(Date.now() / 1000);
  const slot = now - (now % SLOT_SEC);
  const stmts = [
    env.DB.prepare(
      `INSERT INTO latest (id, count, status, updated) VALUES (1, ?1, ?2, ?3)
       ON CONFLICT(id) DO UPDATE SET count = ?1, status = ?2, updated = ?3`
    ).bind(data.count, data.status, now),
  ];
  if (data.status === "ok") {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO slots (start, n, sum, max, min) VALUES (?1, 1, ?2, ?2, ?2)
         ON CONFLICT(start) DO UPDATE SET n = n + 1, sum = sum + ?2,
           max = MAX(COALESCE(max, ?2), ?2), min = MIN(COALESCE(min, ?2), ?2)`
      ).bind(slot, data.count)
    );
  } else if (data.status === "disconnected") {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO slots (start, down) VALUES (?1, 1)
         ON CONFLICT(start) DO UPDATE SET down = down + 1`
      ).bind(slot)
    );
  }
  await env.DB.batch(stmts);
  return new Response(null, { status: 204 });
}

async function current(env) {
  const row = await env.DB.prepare("SELECT count, status, updated FROM latest WHERE id = 1").first();
  return json(row || { count: null, status: "nodata", updated: 0 });
}

/** 'YYYY-MM-DD'(한국 날짜) → 그날 0시의 UTC 초 */
function kstDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return null;
  const t = Date.parse(`${s}T00:00:00+09:00`);
  return Number.isNaN(t) ? null : t / 1000;
}

async function stats(url, env) {
  const unit = url.searchParams.get("unit") || "day";
  const key = UNITS[unit];
  if (!key) return json({ error: `unit은 ${Object.keys(UNITS).join(", ")} 중 하나` }, 400);
  const now = Math.floor(Date.now() / 1000);
  const from = kstDay(url.searchParams.get("from")) ?? now - 90 * 86400;   // 기본: 최근 90일
  const to = (kstDay(url.searchParams.get("to")) ?? now) + 86400;          // to 날짜 포함
  const { results } = await env.DB.prepare(
    `SELECT ${key} AS key,
            ROUND(1.0 * SUM(sum) / SUM(n), 1) AS avg,
            MAX(max) AS max,
            ROUND(SUM(n) * 15 / 60.0) AS minutes,    -- 데이터가 있던 시간(분, 15초 간격 기준)
            SUM(down) AS down
     FROM slots WHERE start >= ?1 AND start < ?2
     GROUP BY key ORDER BY key`
  ).bind(from, to).all();
  return json({ unit, timezone: "Asia/Seoul", rows: results });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const m = request.method;
    try {
      if (m === "POST" && pathname === "/api/count") return await receive(request, env);
      if (m !== "GET" && m !== "HEAD") return text("method not allowed", 405);
      if (pathname === "/" || pathname === "/index.html")
        return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      if (pathname === "/stats" || pathname === "/stats.html")
        return new Response(STATS_PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      if (pathname === "/count.json") return await current(env);
      if (pathname === "/stats.json") return await stats(url, env);
      if (pathname === "/healthz") return text("ok", 200);
      return text("not found", 404);
    } catch (e) {
      console.error(e);
      return text("server error", 500);
    }
  },
};
