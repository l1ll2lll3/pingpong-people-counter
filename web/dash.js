(() => {
  // 혼잡도 기준 (디자인 시안)
  const LEVELS = [
    { name: "한산", range: "0~4명", max: 4, desc: "여유 있어요", color: "var(--quiet)", pale: "var(--quiet-pale)" },
    { name: "보통", range: "5~9명", max: 9, desc: "적당히 붐벼요", color: "var(--normal)", pale: "var(--normal-pale)" },
    { name: "붐빔", range: "10명~", max: Infinity, desc: "많이 붐벼요", color: "var(--busy)", pale: "var(--busy-pale)" },
  ];
  const WD = ["일", "월", "화", "수", "목", "금", "토"], WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
  // 페이지: now(회원 첫 화면 /) · stats(회원 통계 /stats) · admin(관계자 /admin/: 점검과 기간별 추이만)
  const PAGE = document.documentElement.dataset.page, ADMIN = PAGE === "admin";
  const DARK = document.documentElement.classList.contains("dark");
  // 요일×시간대 색: 한 가지 파랑의 단계 (적을수록 배경에 가깝게)
  const RAMP = DARK ? ["#1c3350", "#1f4a80", "#2363b0", "#2f86eb", "#5aa2f0", "#8dbff5", "#c4ddfa"]
                    : ["#cce3fd", "#9dc8f7", "#6aabf1", "#2f86eb", "#2370cd", "#1757ac", "#0e3d7e"];
  const DAY = 86400, KST = 9 * 3600;
  const UNIT = {   // 기간별 그래프: 단위별 제목·범위·보여 줄 개수
    hour: { title: "시간별 평균 인원", range: "최근 24시간", days: 2, n: 24 },
    day: { title: "일별 평균 인원", range: "최근 14일", days: 14, n: 14 },
    week: { title: "주별 평균 인원", range: "최근 12주", days: 84, n: 12 },
    month: { title: "월별 평균 인원", range: "최근 12개월", days: 366, n: 12 },
    quarter: { title: "분기별 평균 인원", range: "최근 8분기", days: 731, n: 8 },
    half: { title: "반기별 평균 인원", range: "최근 3년", days: 1096, n: 6 },
    year: { title: "연도별 평균 인원", range: "전체", days: 0, n: 50 },
  };
  let unit = "day", showTable = false, cache = {};
  const $ = (id) => document.getElementById(id);
  const nowSec = () => Math.floor(Date.now() / 1000);
  const kst = (sec) => new Date((sec + KST) * 1000);                 // getUTC*로 한국 시각을 읽는다
  const kstDate = (daysAgo = 0) => kst(nowSec() - daysAgo * DAY).toISOString().slice(0, 10);
  const hm = (sec) => { const d = kst(sec); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
  const f1 = (v) => (v == null ? "-" : (Math.round(v * 10) / 10).toFixed(1));
  const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? " " + (m % 60) + "분" : ""}` : `${m}분`);
  const level = (n) => LEVELS.findIndex((l) => n <= l.max);

  // 답이 10초 안에 다 오지 않으면 실패로 본다 (연결은 됐는데 답만 멈추면 옛 숫자가 '실시간'으로 계속 남아 있었음, 2026-12-26)
  let skew = 0;   // 서버 시계 - 휴대폰 시계 (초, 응답의 Date 헤더). 오래된 날씨인지 볼 때만 쓴다
  async function get(path, cache = "no-store") {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetch(location.origin + path, { cache, credentials: "same-origin", signal: ctl.signal });
      if (!r.ok) throw new Error(r.status);
      const at = cache === "no-store" ? Date.parse(r.headers.get("Date")) : NaN;
      if (at) skew = Math.round((at - Date.now()) / 1000);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const ok = (rows) => (rows || []).filter((r) => r.avg != null);   // 카메라가 끊겨 숫자가 없는 칸은 그래프에서 뺀다
  const stats = (u, from, to) => get(`/admin/stats.json?unit=${u}&from=${from}&to=${to}`).then((d) => ok(d.rows));
  function combine(rows) {
    const m = rows.reduce((s, r) => s + (r.minutes || 0), 0);
    return m ? { avg: rows.reduce((s, r) => s + r.avg * (r.minutes || 0), 0) / m, max: Math.max(...rows.map((r) => r.max ?? 0)), minutes: m } : null;
  }

  // ---------- 툴팁 ----------
  const tip = $("tip");
  function showTip(e, html) {
    tip.innerHTML = html; tip.style.display = "block";
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 12, y = e.clientY - h - 12;
    if (x + w > innerWidth - 6) x = e.clientX - w - 12;
    if (y < 6) y = e.clientY + 14;
    tip.style.left = Math.max(6, x) + "px"; tip.style.top = y + "px";
  }
  const hideTip = () => (tip.style.display = "none");
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest("[data-hit]")) hideTip(); });
  const S = (tag, a = {}) => { const el = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in a) el.setAttribute(k, a[k]); return el; };
  function hit(el, html) {
    el.setAttribute("data-hit", 1);
    el.addEventListener("pointermove", (e) => showTip(e, html)); el.addEventListener("pointerdown", (e) => showTip(e, html));
    el.addEventListener("pointerleave", hideTip);
  }

  // ---------- 지금 인원 ----------
  function renderNow(d) {
    $("place").textContent = d.place || "홍제미탁구클럽";
    // 서버 답(place가 있음)이나 연결 실패일 때만 공휴일·날씨를 바꾼다. 새로고침 멈춤·불러오는 중일 때는 그대로 둔다
    if (d.place != null || d.offline) { today.holiday = d.holiday || null; today.wx = d.weather || null; }
    renderToday();
    const big = $("big"), badge = $("badge"), marker = $("marker");
    if (d.ok) {
      $("pill").hidden = false; badge.hidden = false;
      $("pill").className = "pill"; $("pill-text").textContent = `실시간 · ${hm(d.measured || d.updated)} 확인`;
      big.className = "big"; big.innerHTML = `${d.count}<small>명</small>`;
      const li = level(d.count), L = LEVELS[li];
      badge.innerHTML = `<i style="background:${L.color}"></i><span>${L.name}</span>`; $("badge-sub").textContent = L.desc;
      LEVELS.forEach((l, i) => { $("lv" + i).style.background = i === li ? l.color : l.pale; $("ln" + i).innerHTML = i === li ? `<b>${l.name} ${l.range}</b>` : `${l.name} ${l.range}`; });
      // 막대 위 삼각형: 그 구간 안에서의 위치
      const lo = li ? LEVELS[li - 1].max + 1 : 0, hi = L.max === Infinity ? lo + 10 : L.max + 1;
      const frac = Math.min(0.95, Math.max(0.05, (d.count - lo + 0.5) / (hi - lo)));
      marker.hidden = false; marker.style.left = `calc(${(li + frac) * 100 / 3}% )`;
    } else {
      // 지금 상태를 그대로. 지난 숫자는 보여 주지 않는다 (사용자 요청)
      // 상태는 큰 글씨 한 곳에만 쓴다 (같은 말이 여러 번 나오지 않게)
      $("pill").hidden = true;
      big.className = "big na"; big.textContent = d.state || "측정 못함";
      badge.hidden = true; $("badge-sub").textContent = "";
      LEVELS.forEach((l, i) => { $("lv" + i).style.background = "var(--empty)"; $("ln" + i).textContent = `${l.name} ${l.range}`; });
      marker.hidden = true;
    }
    renderCompare(d);
  }

  // ---------- 오늘 날짜·시각·공휴일 (첫 화면 맨 위) ----------
  // 날짜와 시각은 이 휴대폰 시계로 한국 시간을 쓴다 (서버에 연결되지 않아도 나옴). 토요일 파랑, 일요일·공휴일 빨강.
  // 공휴일은 서버가 now.json에 오늘 것만 넣어 준다. 목록을 못 받았거나 서버에 닿지 않으면 표시만 빠진다.
  const today = { holiday: null, wx: null, drawn: "" };
  function renderToday() {
    const el = $("day");
    if (!el) return;
    const t = kst(nowSec()), day = kstDate(), wd = t.getUTCDay();
    const hol = today.holiday && today.holiday.day === day ? today.holiday.name : "";   // 자정이 지나면 어제 공휴일은 빼고
    el.textContent = `${t.getUTCMonth() + 1}월 ${t.getUTCDate()}일 ${WD[wd]}요일`;
    el.className = "d" + (hol || wd === 0 ? " red" : wd === 6 ? " sat" : "");
    $("clock").textContent = hm(nowSec());
    $("hol").textContent = hol ? `${hol} · 공휴일` : ""; $("hol").hidden = !hol;
    renderWeather();   // 새로고침이 멈춘 채 열어 둬도 오래된 날씨는 지우고, 해가 지면 달로 바꾼다
  }

  // ---------- 날씨 (서버가 1시간마다 받아 now.json에 함께 보냄, 2시간 넘은 것은 안 옴) ----------
  const WX_MAX_AGE = 2 * 3600;   // 서버(WEATHER_MAX_AGE)와 같게
  /** 홍제동(37.589, 126.944)에 해가 떠 있나. 날짜로 해 뜨고 지는 시각을 계산한다 (오차 몇 분. 12월 26일 07:45~17:20, 6월 21일 05:11~19:57) */
  function sunUp(sec) {
    const t = kst(sec), n = Math.floor((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5) + 1, R = Math.PI / 180;
    const decl = -23.44 * R * Math.cos(2 * Math.PI * (n + 10) / 365), b = 2 * Math.PI * (n - 81) / 364, lat = 37.589 * R;
    const noon = 12 + (135 - 126.944) / 15 - (9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)) / 60;
    const half = Math.acos((Math.sin(-0.833 * R) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl))) / R / 15;
    const h = t.getUTCHours() + t.getUTCMinutes() / 60;
    return h >= noon - half && h < noon + half;
  }
  // 그림 종류: Open-Meteo 날씨 코드 → 맑음·구름 조금·흐림·비·눈 (해가 진 뒤 맑으면 달). 화면 위쪽 배경도 같은 종류로 물들인다
  function sky(code, night) {
    if (code == null) return null;
    if (code <= 1) return night ? "moon" : "sun";
    if (code === 2) return night ? "moonpart" : "part";
    if (code === 3 || code === 45 || code === 48) return "cloud";
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
    if (code >= 51) return "rain";
    return null;
  }
  const CLOUD = '<path d="M12 31h17a7 7 0 0 0 0-14 9 9 0 0 0-17.3 2.6A5.7 5.7 0 0 0 12 31z" fill="#a9b4c0"/>';
  const SUN_RAYS = (cx, cy, r1, r2, w) => [0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
    const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180);
    return `<line x1="${cx + c * r1}" y1="${cy + s * r1}" x2="${cx + c * r2}" y2="${cy + s * r2}"/>`;
  }).join("").replace(/^/, `<g stroke="#f5a524" stroke-width="${w}" stroke-linecap="round">`) + "</g>";
  const MOON = (x, y, k) => `<path transform="translate(${x},${y}) scale(${k})" d="M25 5a11 11 0 1 0 10 15A9 9 0 0 1 25 5z" fill="#e9c46a"/>`;
  const ICONS = {
    sun: SUN_RAYS(20, 20, 12, 17, 3) + '<circle cx="20" cy="20" r="7.5" fill="#f5a524"/>',
    moon: MOON(-3, 0, 1),
    part: SUN_RAYS(14, 14, 9.5, 12.5, 2.6) + '<circle cx="14" cy="14" r="7" fill="#f5a524"/><g transform="translate(3,3)">' + CLOUD + "</g>",
    moonpart: MOON(-4, -2, .8) + '<g transform="translate(3,3)">' + CLOUD + "</g>",
    cloud: '<g transform="translate(0,-1)">' + CLOUD + "</g>",
    rain: '<g transform="translate(0,-5)">' + CLOUD + '</g><g stroke="#4a9be8" stroke-width="2.6" stroke-linecap="round"><line x1="14" y1="31" x2="12" y2="36"/><line x1="21" y1="31" x2="19" y2="36"/><line x1="28" y1="31" x2="26" y2="36"/></g>',
    snow: `<g class="flake" stroke-width="2.6" stroke-linecap="round" fill="none">${[0, 60, 120, 180, 240, 300].map((a) => `<path transform="rotate(${a} 20 20)" d="M20 20V3.5M20 10.4l-4.4-4.4M20 10.4l4.4-4.4"/>`).join("")}</g>`,   // 큰 눈송이 (구름 아래 점은 비처럼 보여 바꿈, 2026-12-27 사용자 요청)
  };
  function renderWeather() {
    const el = $("weather"), w = today.wx, root = document.documentElement;
    if (!w || w.temp == null || nowSec() + skew - w.at >= WX_MAX_AGE) { el.hidden = true; delete root.dataset.wx; today.drawn = ""; return; }
    const k = sky(w.code, !sunUp(nowSec())), key = [k, w.at, w.temp, w.text, w.precip, w.diff].join("|");
    if (key === today.drawn) return;   // 바뀐 것이 없으면 다시 그리지 않는다
    today.drawn = key;
    const rain = w.precip > 0 ? ` ${w.precip}mm` : "";
    // 어제 같은 시각과 비교 (2026-12-26 사용자 요청). 1도도 차이 나지 않으면 '비슷해요', 어제 기록이 없으면 줄을 뺀다
    const yd = w.diff == null ? "" : Math.abs(w.diff) < 1 ? "어제와 비슷해요" : `어제보다 ${Math.round(Math.abs(w.diff))}° ${w.diff > 0 ? "높아요" : "낮아요"}`;
    el.innerHTML = (k ? `<svg viewBox="0 0 40 40" aria-hidden="true">${ICONS[k]}</svg>` : "")
      + `<div><div class="tp">${Math.round(w.temp)}°C<span>${esc(w.text || "")}${rain}</span></div>`
      + (yd ? `<div class="yd">${yd}</div>` : "")
      + `<div class="src">홍제동 · ${hm(w.at)} · <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a></div></div>`;
    el.hidden = false;
    if (k) root.dataset.wx = k === "moonpart" ? "part" : k; else delete root.dataset.wx;
  }
  if ($("day")) { renderToday(); setInterval(renderToday, 15000); }   // 날짜는 서버 답을 기다리지 않고 바로

  /** 평소(최근 30일 같은 요일·시간대, 서버가 now.json에 함께 보냄)와 비교하는 문장 */
  function renderCompare(d) {
    if (!d.ok) {
      $("compare").innerHTML = `${esc(d.line || "")}<span class="muted">${esc((d.details || []).join(" "))}</span>`;
      return;
    }
    const t = kst(d.measured || d.updated), wd = t.getUTCDay(), h = t.getUTCHours(), u = d.usual;
    if (!u) { $("compare").innerHTML = `평소 ${WD[wd]}요일 ${h}시 기록이 아직 충분하지 않아요.`; return; }
    const avg = Math.round(u.avg), diff = d.count - avg;   // 보이는 숫자끼리 빼서 맞아떨어지게
    const tail = diff === 0 ? "와 비슷해요." : diff > 0 ? `보다 ${diff}명 많아요.` : `보다 ${-diff}명 적어요.`;
    $("compare").textContent = `평소 ${WD[wd]}요일 ${h}시(평균 ${avg}명)${tail}`;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ---------- 오늘 흐름 (시간별 최대·최소, 사이를 색으로 채움) ----------
  function renderFlow(slots) {
    const el = $("c-flow");
    if (!slots.length) { el.innerHTML = `<div class="empty">오늘 기록이 아직 없어요</div>`; return; }
    const byH = new Map();
    for (const r of slots) {
      const h = Math.floor(+r.key / 3600) * 3600, o = byH.get(h), lo = r.min ?? r.avg;
      byH.set(h, o ? { t: h, max: Math.max(o.max, r.max), min: Math.min(o.min, lo), m: o.m + r.minutes }
                   : { t: h, max: r.max, min: lo, m: r.minutes });
    }
    const pts = [...byH.values()].sort((a, b) => a.t - b.t);
    const today0 = Date.parse(kstDate(0) + "T00:00:00+09:00") / 1000;
    const startH = Math.min(9, Math.floor((pts[0].t - today0) / 3600));
    const endH = Math.min(24, Math.max(startH + 12, Math.ceil((nowSec() - today0) / 3600) + 1));
    const t0 = today0 + startH * 3600, t1 = today0 + endH * 3600;
    const W = Math.max(240, el.clientWidth), H = 150, m = { l: 24, r: 8, t: 12, b: 24 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const raw = Math.max(4, ...pts.map((p) => p.max)), step = [1, 2, 5, 10, 20].find((s) => raw / s <= 4) || 50;
    const ymax = Math.ceil(raw / step) * step;
    const x = (t) => m.l + ((t + 1800 - t0) / (t1 - t0)) * pw, y = (v) => m.t + ph - (v / ymax) * ph;
    const svg = S("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "오늘 시간별 최대·최소 인원" });
    for (let v = 0; v <= ymax; v += step) {
      svg.append(S("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)" }));
      const t = S("text", { x: m.l - 6, y: y(v) + 4, "text-anchor": "end" }); t.textContent = v; svg.append(t);
    }
    // 기록이 1시간 넘게 비면 끊는다 (PC가 꺼져 있던 시간)
    const runs = []; let run = [];
    pts.forEach((p, i) => { if (i && p.t - pts[i - 1].t > 3600) { runs.push(run); run = []; } run.push(p); });
    runs.push(run);
    const path = (r, k) => r.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
    for (const r of runs) {
      const back = [...r].reverse().map((p) => `L${x(p.t).toFixed(1)},${y(p.min).toFixed(1)}`).join("");
      svg.append(S("path", { d: `${path(r, "max")}${back}Z`, fill: "var(--blue-wash)" }));
      svg.append(S("path", { d: path(r, "max"), fill: "none", stroke: "var(--blue-dark)", "stroke-width": 2, "stroke-linejoin": "round" }));
      svg.append(S("path", { d: path(r, "min"), fill: "none", stroke: "var(--blue)", "stroke-width": 2, "stroke-linejoin": "round" }));
      for (const p of r) {
        svg.append(S("circle", { cx: x(p.t), cy: y(p.max), r: 3, fill: "var(--blue-dark)" }));
        svg.append(S("circle", { cx: x(p.t), cy: y(p.min), r: 3, fill: "var(--blue)" }));
      }
    }
    for (let h = startH; h <= endH; h += 3) {
      const tx = S("text", { x: Math.min(W - 14, Math.max(m.l + 8, m.l + ((h - startH) * 3600 / (t1 - t0)) * pw)), y: H - 6, "text-anchor": "middle" });
      tx.textContent = `${h}시`; svg.append(tx);
    }
    // 마우스·터치: 가장 가까운 시간
    const ov = S("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "transparent" });
    const guide = S("line", { y1: m.t, y2: m.t + ph, stroke: "var(--axis)", "stroke-dasharray": "3 3", visibility: "hidden" });
    svg.append(guide, ov);
    const near = (e) => {
      const bx = svg.getBoundingClientRect(), px = (e.clientX - bx.left) * (W / bx.width);
      return pts.reduce((a, b) => (Math.abs(x(b.t) - px) < Math.abs(x(a.t) - px) ? b : a));
    };
    const on = (e) => { const p = near(e); guide.setAttribute("x1", x(p.t)); guide.setAttribute("x2", x(p.t)); guide.setAttribute("visibility", "visible");
      showTip(e, `<span class="m">${hm(p.t)}~${hm(p.t + 3600)}</span><br><b>최대 ${p.max}명</b> · 최소 ${Math.round(p.min)}명`); };
    ov.setAttribute("data-hit", 1);
    ov.addEventListener("pointermove", on); ov.addEventListener("pointerdown", on);
    ov.addEventListener("pointerleave", () => { guide.setAttribute("visibility", "hidden"); hideTip(); });
    el.replaceChildren(svg);
  }

  // ---------- 기간별 평균 (막대 + 최대 표시) ----------
  const keyShort = {
    hour: (k) => `${+k.slice(11, 13)}시`, day: (k) => `${+k.slice(5, 7)}/${+k.slice(8)}`, week: (k) => `${+k.slice(5, 7)}/${+k.slice(8)}`,
    month: (k) => `${+k.slice(5)}월`, quarter: (k) => `${k.slice(2, 4)}년 ${k.slice(-1)}분기`,
    half: (k) => `${k.slice(2, 4)}년 ${k.endsWith("1") ? "상" : "하"}반기`, year: (k) => `${k}년`,
  };
  const keyLong = {
    hour: (k) => `${+k.slice(5, 7)}월 ${+k.slice(8, 10)}일 ${+k.slice(11, 13)}시`,
    day: (k) => `${+k.slice(5, 7)}월 ${+k.slice(8)}일 (${WD[new Date(k + "T12:00:00+09:00").getUTCDay()]})`,
    week: (k) => `${+k.slice(5, 7)}월 ${+k.slice(8)}일 주`, month: (k) => `${k.slice(0, 4)}년 ${+k.slice(5)}월`,
    quarter: (k) => `${k.slice(0, 4)}년 ${k.slice(-1)}분기`, half: (k) => `${k.slice(0, 4)}년 ${k.endsWith("1") ? "상" : "하"}반기`, year: (k) => `${k}년`,
  };
  function renderTrend(rows) {
    const el = $("c-trend"), U = UNIT[unit];
    $("trend-title").textContent = U.title; $("trend-range").textContent = U.range;
    rows = rows.slice(-U.n);
    if (!rows.length) { el.innerHTML = `<div class="empty">이 기간의 기록이 아직 없어요</div>`; $("trend-sum").innerHTML = "&nbsp;"; $("trend-table").innerHTML = ""; return; }
    const all = combine(rows), top = rows.reduce((a, b) => (b.avg > a.avg ? b : a));
    $("trend-sum").innerHTML = `평균 <b>${f1(all.avg)}명</b> &nbsp; 최대 <b>${all.max}명</b> &nbsp; <span class="muted">가장 붐빈 때 · </span><b>${keyLong[unit](top.key)}</b>`;
    const W = Math.max(240, el.clientWidth), H = 240, m = { l: 28, r: 6, t: 22, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const raw = Math.max(...rows.map((r) => r.max), 1), step = [1, 2, 5, 10, 20, 50].find((s) => raw / s <= 4) || 100;
    const ymax = Math.ceil(raw / step) * step, y = (v) => m.t + ph - (v / ymax) * ph;
    const svg = S("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": U.title });
    for (let v = 0; v <= ymax; v += step) {
      svg.append(S("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)" }));
      const t = S("text", { x: m.l - 8, y: y(v) + 4, "text-anchor": "end" }); t.textContent = v; svg.append(t);
    }
    const band = pw / rows.length, bw = Math.max(2, Math.min(36, band * 0.66)), every = Math.ceil(rows.length / Math.max(1, Math.floor(pw / 52)));
    rows.forEach((r, i) => {
      const cx = m.l + band * i + band / 2, x0 = cx - bw / 2, top = y(r.avg), last = i === rows.length - 1;
      const rr = Math.min(4, bw / 2, m.t + ph - top);
      svg.append(S("path", { d: `M${x0},${m.t + ph}V${top + rr}Q${x0},${top} ${x0 + rr},${top}H${x0 + bw - rr}Q${x0 + bw},${top} ${x0 + bw},${top + rr}V${m.t + ph}Z`,
        fill: last ? "var(--blue-dark)" : "var(--blue)" }));
      svg.append(S("line", { x1: cx - bw / 2 - 2, x2: cx + bw / 2 + 2, y1: y(r.max), y2: y(r.max), stroke: "var(--ink)", "stroke-width": 2.5, "stroke-linecap": "round" }));
      if (last) { const t = S("text", { x: cx, y: y(r.max) - 7, "text-anchor": "middle", class: "val" }); t.textContent = f1(r.avg); svg.append(t); }
      if ((rows.length - 1 - i) % every === 0) { const t = S("text", { x: cx, y: H - 7, "text-anchor": "middle" }); t.textContent = keyShort[unit](r.key); svg.append(t); }
      const hr = S("rect", { x: m.l + band * i, y: m.t, width: band, height: ph, fill: "transparent" });
      hit(hr, `<span class="m">${keyLong[unit](r.key)}</span><br><b>평균 ${f1(r.avg)}명</b> · 최대 ${r.max}명<br><span class="m">기록 ${mins(r.minutes)}</span>`);
      svg.append(hr);
    });
    el.replaceChildren(svg);
    $("trend-table").innerHTML = `<table><thead><tr><th>기간</th><th>평균</th><th>최대</th><th>기록 시간</th><th>카메라 문제</th><th>불 꺼짐</th></tr></thead><tbody>${
      rows.slice().reverse().map((r) => `<tr><td>${keyLong[unit](r.key)}</td><td>${f1(r.avg)}명</td><td>${r.max}명</td><td>${mins(r.minutes)}</td><td>${
        r.down ? "약 " + mins(Math.max(1, Math.round(r.down * 15 / 60))) : "-"}</td><td>${
        r.dark ? "약 " + mins(Math.max(1, Math.round(r.dark * 15 / 60))) : "-"}</td></tr>`).join("")}</tbody></table>`;
  }

  // ---------- 요일 × 시간대 ----------
  function hourOrder(hours) {   // 기록 없는 가장 긴 구간(새벽)을 끝으로 보낸다
    const hs = [...new Set(hours)].sort((a, b) => a - b);
    if (!hs.length) return [];
    let start = hs[0], gap = -1;
    hs.forEach((h, i) => { const g = (hs[(i + 1) % hs.length] - h + 24) % 24 || 24; if (g > gap) { gap = g; start = hs[(i + 1) % hs.length]; } });
    return Array.from({ length: hs.length === 1 ? 1 : 25 - gap }, (_, i) => (start + i) % 24);
  }
  function renderHeat(rows) {
    const el = $("c-heat");
    if (!rows.length) { el.innerHTML = `<div class="empty">기록이 쌓이면 요일·시간대별로 보여 드려요</div>`; $("ramp-legend").hidden = $("insights").hidden = true; return; }
    const map = new Map(rows.map((r) => [r.key, r])), cols = hourOrder(rows.map((r) => +r.key.slice(2)));
    const vals = rows.map((r) => r.avg), lo = Math.min(...vals), hi = Math.max(...vals);
    const color = (v) => RAMP[hi > lo ? Math.round(((v - lo) / (hi - lo)) * (RAMP.length - 1)) : 3];
    const box = el.parentElement.clientWidth, l = 26, t = 20;
    const cw = Math.max(14, Math.min(60, Math.floor((box - l) / cols.length))), ch = 30, gap = cw < 24 ? 3 : 4;
    const W = l + cw * cols.length, H = t + ch * 7;
    const svg = S("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "요일과 시간대별 평균 인원" });
    cols.forEach((h, ci) => { if (h % 3 === 0) { const tx = S("text", { x: l + ci * cw + cw / 2, y: 12, "text-anchor": "middle" }); tx.textContent = h; svg.append(tx); } });
    WD_ORDER.forEach((wd, ri) => {
      const ty = S("text", { x: 0, y: t + ri * ch + ch / 2 + 4 }); ty.textContent = WD[wd]; svg.append(ty);
      cols.forEach((h, ci) => {
        const r = map.get(`${wd} ${String(h).padStart(2, "0")}`);
        const c = S("rect", { x: l + ci * cw + gap / 2, y: t + ri * ch + gap / 2, width: cw - gap, height: ch - gap, rx: Math.min(6, cw / 4), fill: r ? color(r.avg) : "var(--empty)" });
        hit(c, r ? `<span class="m">${WD[wd]}요일 ${h}시대</span><br><b>평균 ${f1(r.avg)}명</b> · 최대 ${r.max}명<br><span class="m">기록 ${mins(r.minutes)}</span>`
                 : `<span class="m">${WD[wd]}요일 ${h}시대</span><br>기록 없음`);
        svg.append(c);
      });
    });
    el.replaceChildren(svg);
    $("ramp-legend").hidden = false; $("ramp-lo").textContent = `한산 ${f1(lo)}명`; $("ramp-hi").textContent = `붐빔 ${f1(hi)}명`;
    const solid = rows.filter((r) => r.minutes >= 20);   // 기록이 너무 짧은 칸은 제외
    if (solid.length >= 2) {
      const a = solid.reduce((x, y) => (y.avg < x.avg ? y : x)), b = solid.reduce((x, y) => (y.avg > x.avg ? y : x));
      const nm = (r) => `${WD[+r.key[0]]}요일 ${+r.key.slice(2)}시`;
      // 고르는 기준은 평균, 보여 주는 것은 그 시간대의 최대·최소 (2026-12-08 사용자 결정). min이 없는 옛 계산이면 최대만
      const range = (r) => (r.min != null ? `최대 ${r.max}명 · 최소 ${r.min}명` : `최대 ${r.max}명`);
      $("ins-lo").textContent = nm(a); $("ins-lo-s").textContent = range(a);
      $("ins-hi").textContent = nm(b); $("ins-hi-s").textContent = range(b);
      $("insights").hidden = false;
    } else $("insights").hidden = true;
  }

  // ---------- 날씨와 인원 (회원 통계, 서버가 하루 한 번 계산) ----------
  // 같은 날짜 축에 기온(위)과 평균 인원(아래) 두 그래프. 단위가 달라 한 그래프에 축 두 개로 겹치지 않는다
  const SKY = { rain: "비", snow: "눈" };
  function renderWx(w) {
    const el = $("c-wx");
    if (!el) return;
    const days = (w && w.days) || [];
    if (!days.length) {
      el.innerHTML = `<div class="empty">기록이 쌓이면 날짜별로 보여 드려요</div>`;
    } else {
      // 첫 기록 날부터 어제까지 빠짐없이 (기록 없는 날은 빈칸)
      const map = new Map(days.map((d) => [d.day, d])), list = [];
      for (let t = Date.parse(days[0].day + "T12:00:00+09:00") / 1000, end = Date.parse(kstDate(1) + "T12:00:00+09:00") / 1000; t <= end; t += DAY) {
        const k = kst(t).toISOString().slice(0, 10); list.push(map.get(k) || { day: k });
      }
      const W = Math.max(240, el.clientWidth), m = { l: 30, r: 8 }, pw = W - m.l - m.r;
      const top = { t: 30, h: 64 }, sky = top.t + top.h + 18, bot = { t: top.t + top.h + 48, h: 120 }, H = bot.t + bot.h + 22;
      const svg = S("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "날짜별 평균 기온과 평균 인원" });
      const label = (y, s) => { const t = S("text", { x: 0, y, class: "ttl" }); t.textContent = s; svg.append(t); };
      label(12, "기온 (°C)"); label(bot.t - 10, "평균 인원 (명)");
      // 기온: 위
      const temps = list.map((d) => d.temp).filter((v) => v != null);
      if (!temps.length) temps.push(0, 10);   // 기온 기록이 하루도 없으면 빈 눈금만 (최솟값·최댓값이 무한대가 되지 않게)
      const tlo = Math.min(...temps), thi = Math.max(...temps), tstep = [1, 2, 5, 10].find((s) => (thi - tlo) / s <= 3) || 20;
      const t0 = Math.floor(tlo / tstep) * tstep, t1 = Math.max(t0 + tstep, Math.ceil(thi / tstep) * tstep);
      const ty = (v) => top.t + top.h - ((v - t0) / (t1 - t0)) * top.h;
      for (let v = t0; v <= t1; v += tstep) {
        svg.append(S("line", { x1: m.l, x2: W - m.r, y1: ty(v), y2: ty(v), stroke: v === 0 ? "var(--axis)" : "var(--grid)" }));
        const t = S("text", { x: m.l - 6, y: ty(v) + 4, "text-anchor": "end" }); t.textContent = v; svg.append(t);
      }
      // 인원: 아래
      const raw = Math.max(1, ...list.map((d) => d.avg || 0)), step = [1, 2, 5, 10, 20].find((s) => raw / s <= 3) || 50;
      const ymax = Math.ceil(raw / step) * step, y = (v) => bot.t + bot.h - (v / ymax) * bot.h;
      for (let v = 0; v <= ymax; v += step) {
        svg.append(S("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)" }));
        const t = S("text", { x: m.l - 6, y: y(v) + 4, "text-anchor": "end" }); t.textContent = v; svg.append(t);
      }
      const band = pw / list.length, bw = Math.max(2, Math.min(22, band * 0.6)), every = Math.ceil(list.length / Math.max(1, Math.floor(pw / 46)));
      const cx = (i) => m.l + band * i + band / 2;
      // 기온 선 (기록 없는 날에서 끊김)
      let dpath = "", pen = false;
      list.forEach((d, i) => { if (d.temp == null) { pen = false; return; } dpath += `${pen ? "L" : "M"}${cx(i).toFixed(1)},${ty(d.temp).toFixed(1)}`; pen = true; });
      svg.append(S("path", { d: dpath, fill: "none", stroke: "var(--ink)", "stroke-width": 2, "stroke-linejoin": "round" }));
      list.forEach((d, i) => {
        if (d.temp != null) svg.append(S("circle", { cx: cx(i), cy: ty(d.temp), r: 3.5, fill: "var(--ink)", stroke: "var(--card)", "stroke-width": 1.5 }));
        if (d.sky) { const t = S("text", { x: cx(i), y: sky + 4, "text-anchor": "middle", class: "sky" }); t.textContent = SKY[d.sky]; svg.append(t); }
        if (d.avg != null) {
          const x0 = cx(i) - bw / 2, tp = y(d.avg), rr = Math.min(4, bw / 2, bot.t + bot.h - tp);
          svg.append(S("path", { d: `M${x0},${bot.t + bot.h}V${tp + rr}Q${x0},${tp} ${x0 + rr},${tp}H${x0 + bw - rr}Q${x0 + bw},${tp} ${x0 + bw},${tp + rr}V${bot.t + bot.h}Z`, fill: "var(--blue)" }));
        }
        if ((list.length - 1 - i) % every === 0) { const t = S("text", { x: cx(i), y: H - 6, "text-anchor": "middle" }); t.textContent = keyShort.day(d.day); svg.append(t); }
        const hr = S("rect", { x: m.l + band * i, y: top.t, width: band, height: bot.t + bot.h - top.t, fill: "transparent" });
        hit(hr, `<span class="m">${keyLong.day(d.day)}</span><br>` + (d.avg != null || d.temp != null
          ? `<b>평균 ${d.avg != null ? f1(d.avg) + "명" : "-"}</b> · 기온 ${d.temp != null ? f1(d.temp) + "°C" : "-"}${d.sky ? " · " + SKY[d.sky] : ""}`
            + (d.minutes ? `<br><span class="m">기록 ${mins(d.minutes)}</span>` : "")
          : "기록 없음"));
        svg.append(hr);
      });
      el.replaceChildren(svg);
    }
    // 날씨·기온대별: 평소(같은 요일·같은 시간대의 다른 날)보다 몇 % 많았나
    const groups = (w && w.groups) || [];
    const row = (g) => `<div class="wx-row"><span class="n">${esc(g.name)}</span><span class="v">${
      g.diff == null ? `<span class="muted">${g.hours ? "기록이 아직 적어요" : "비교할 기록이 아직 없어요"}</span>`
      : Math.abs(g.diff) < 5 ? "평소와 <b>비슷해요</b>" : `평소보다 <b>${Math.abs(g.diff)}% ${g.diff > 0 ? "많아요" : "적어요"}</b>`
    }</span><span class="h">${g.hours ? `${g.hours}시간` : ""}</span></div>`;
    const part = (type, title) => { const gs = groups.filter((g) => g.type === type); return gs.length ? `<div class="wx-grp"><div class="k">${title}</div>${gs.map(row).join("")}</div>` : ""; };
    $("wx-cmp").innerHTML = groups.length ? part("sky", "날씨") + part("temp", "기온") : "";
    $("wx-note").textContent = "평소는 같은 요일·같은 시간대의 다른 날 평균이에요. 그 시간대 기록이 다른 날에도 있어야 비교에 들어가고, "
      + "비교한 시간이 5시간이 안 되면 숫자를 보여 주지 않아요. 날씨는 매시 7분에 받은 홍제동 날씨라 잠깐 온 비는 빠질 수 있어요. 비에는 이슬비·소나기도 들어가요."
      + (w && w.since ? ` ${+w.since.slice(5, 7)}월 ${+w.since.slice(8)}일부터의 기록으로 계산했어요.` : "");
  }

  // ---------- 불러오기 ----------
  // 받아 오지 못하면 전에 받은 숫자를 남겨 두지 않고 "확인 불가"로 바꾼다
  async function loadNow() {
    try { const d = await get("/now.json"); renderNow(d); return d; }
    catch { renderNow(unreachable()); return null; }
  }
  /** 받아 오지 못했을 때: 휴대폰이 오프라인인지, 서버에 닿지 않는지 */
  const unreachable = () => ({ ok: false, state: "확인 불가", details: [], offline: true,
    line: navigator.onLine === false ? "휴대폰이 인터넷에 연결되어 있지 않아요." : "인원 서버에 연결할 수 없어요. 잠시 뒤 다시 열어 주세요." });

  // ---------- 관계자 점검 ----------
  const DIAG = [["pc", "PC", (v) => v], ["v", "버전", (v) => v], ["up", "PC 켜진 지", (v) => dur(v)], ["run_s", "프로그램 실행", (v) => dur(v)],
    ["fps", "받는 영상", (v) => v + "fps"], ["ms", "사람 세기", (v) => (v / 1000).toFixed(1) + "초/장"], ["sat", "화면 채도", (v) => v],
    ["bri", "밝기", (v) => v], ["cpu", "CPU", (v) => v + "%"], ["mem", "메모리", (v) => v + "MB"], ["fail", "보내기 실패", (v) => v + "번"]];
  function dur(s) { s = Math.round(s); return s < 3600 ? Math.max(1, Math.round(s / 60)) + "분" : s < 86400 ? Math.floor(s / 3600) + "시간" : Math.floor(s / 86400) + "일"; }
  function dayTime(sec) {   // 오늘 "22:55", 어제 "어제 22:55", 그 전 "12/6 22:55" (화면을 연 때 기준)
    const day = (x) => kst(x).toISOString().slice(0, 10), d = kst(sec);
    const pre = day(sec) === day(nowSec()) ? "" : day(sec) === day(nowSec() - 86400) ? "어제 " : `${d.getUTCMonth() + 1}/${d.getUTCDate()} `;
    return pre + hm(sec);
  }
  function renderCheck(d) {
    $("chain").innerHTML = d.chain.map((c) => `<span class="lk ${c.st}"><i></i>${esc(c.name)}${c.note ? ` <small>${esc(c.note)}</small>` : ""}</span>`).join('<span class="ar">→</span>');
    $("cause").textContent = d.cause; $("action").textContent = d.action || "";
    const g = Object.assign({ pc: d.pc, v: d.v }, d.diag || {});
    $("diag").innerHTML = DIAG.filter(([k]) => g[k] != null && g[k] !== "").map(([k, n, f]) => `<span>${n} <b>${esc(f(g[k]))}</b></span>`).join("")
      + (d.updated ? `<span>마지막 소식 <b>${dayTime(d.updated)}</b></span>` : "");
    // 공휴일 인증키처럼 계속 알려야 할 것은 기록 맨 위에 (서버가 조건이 맞는 동안 notices로 보냄)
    const notes = (d.notices || []).map((n) => `<li class="notice"><span>알림</span>${esc(n)}</li>`).join("");
    $("events").innerHTML = notes + (d.events.length ? d.events.map((e) => `<li class="${e.kind}"><span>${dayTime(e.at)}</span>${esc(e.text)}</li>`).join("")
      : '<li><span></span>최근 30일 기록 없음</li>');
  }
  async function loadCheck() {
    try { const d = await get("/admin/status.json"); renderCheck(d); return d; }
    catch { renderCheck({ chain: [{ name: "서버", st: "bad", note: "응답 없음" }], cause: unreachable().line, action: "", events: [] }); return null; }
  }
  async function loadTrend() {
    const u = unit, U = UNIT[u];
    cache.trend = null;   // 받는 동안 화면 크기가 바뀌어도 전 단위 기록을 새 단위로 그리지 않게
    try {
      let rows = await stats(u, U.days ? kstDate(U.days - 1) : "2020-01-01", kstDate(0));
      if (u !== unit) return;   // 그사이 다른 단위를 눌렀으면 늦게 온 답은 버린다
      if (u === "hour") {       // 이번 시간까지 24시간만 (기록 없는 새벽 때문에 어제 아침까지 거슬러 갔음)
        const k = kst(nowSec() - 23 * 3600).toISOString(), from = `${k.slice(0, 10)} ${k.slice(11, 13)}:00`;
        rows = rows.filter((r) => r.key >= from);
      }
      cache.trend = rows; renderTrend(rows);
    } catch {
      if (u !== unit) return;
      $("trend-title").textContent = U.title; $("trend-range").textContent = U.range; $("trend-sum").innerHTML = "&nbsp;"; $("trend-table").innerHTML = "";
      $("c-trend").innerHTML = `<div class="empty">불러올 수 없어요</div>`;
    }
  }
  /**
   * 통계: 서버가 10분·1시간마다 미리 계산해 둔 것(/public.json)을 열 때 한 번만 받는다 (자동 새로고침 없음).
   * 휴대폰이 5분 동안 저장해 두므로 그 안에 다시 열면 서버에 묻지 않는다. 새로고침 단추는 저장본을 무시한다.
   */
  async function loadStats(fresh) {
    try {
      const p = await get("/public.json", fresh ? "no-store" : "default");
      const slots = ok(p.today), heat = ok(p.heat);
      cache.slots = slots; cache.heat = heat; cache.wx = p.weather;
      renderFlow(slots); renderHeat(heat); renderWx(p.weather);
      if ($("basis")) $("basis").textContent = p.at ? `${dayTime(p.at)} 기준` : "";
    } catch {   // 전에 받은 그래프도 남기지 않는다
      cache.slots = cache.heat = cache.wx = null;
      ["c-flow", "c-heat", "c-wx"].forEach((id) => ($(id).innerHTML = `<div class="empty">불러올 수 없어요</div>`));
      $("ramp-legend").hidden = $("insights").hidden = true; $("wx-cmp").innerHTML = ""; $("wx-note").textContent = "";
      $("basis").textContent = navigator.onLine === false ? "인터넷 연결 안 됨" : "받지 못함";
    }
  }

  // ---------- 지금 인원 자동 새로고침 ----------
  // 화면을 보고 있는 동안만 poll초마다 새로 받고, poll_for초(10분)가 지나면 멈춘다 (Cloudflare 무료 한도, docs/TEST.md 10장).
  // 두 값은 서버가 now.json에 넣어 보낸다. 멈추면 옛 숫자를 남기지 않고 "다시 보기"만 보여 준다.
  const live = { timer: 0, until: 0, last: 0, span: 600000 };
  async function liveTick() {
    clearTimeout(live.timer);
    const d = ADMIN ? await loadCheck() : await loadNow();   // 관계자 화면은 점검 칸만 (지금 인원은 점검 문장에 있음)
    live.last = Date.now();
    const every = ((d && d.poll) || 30) * 1000, span = ((d && d.poll_for != null) ? d.poll_for : 600) * 1000;
    live.span = span;
    if (!live.until) live.until = span ? Date.now() + span : Infinity;
    if (document.hidden) return;
    const left = live.until - Date.now();
    live.timer = left > every ? setTimeout(liveTick, every) : setTimeout(stopLive, Math.max(0, left));
  }
  function startLive() { live.until = 0; liveTick(); }
  function stopLive() {
    clearTimeout(live.timer); live.until = -1;
    const msg = `${Math.max(1, Math.round(live.span / 60000))}분이 지나 자동 새로고침을 멈췄어요.`;
    if (ADMIN) {
      ["chain", "diag", "events"].forEach((id) => ($(id).innerHTML = ""));
      $("cause").textContent = msg; $("action").innerHTML = `<button class="btn again" id="again">점검 다시 보기</button>`;
    } else {
      renderNow({ ok: false, state: "새로고침 멈춤", line: msg, details: [] });
      $("compare").insertAdjacentHTML("beforeend", `<button class="btn again" id="again">지금 인원 다시 보기</button>`);
    }
    $("again").addEventListener("click", startLive);
  }
  if (PAGE !== "stats") document.addEventListener("visibilitychange", () => {   // 통계는 자동 새로고침이 없다
    if (document.hidden) { clearTimeout(live.timer); return; }   // 안 보는 동안은 받지 않는다
    // 다시 보면 바로 새로 받는다. 1분 넘게 지났으면 그동안의 옛 숫자를 먼저 지운다
    if (Date.now() - live.last > 60000) {
      if (ADMIN) { ["chain", "diag", "events"].forEach((id) => ($(id).innerHTML = "")); $("cause").textContent = "불러오는 중"; $("action").textContent = ""; }
      else renderNow({ ok: false, state: "불러오는 중", line: "", details: [] });
    }
    startLive();
  });

  if ($("seg")) {
    const seg = $("seg");
    const mark = () => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.u === unit)));
    seg.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; unit = b.dataset.u; mark(); loadTrend(); });
    mark();
    $("table-btn").addEventListener("click", () => {
      showTable = !showTable; $("trend-table").hidden = !showTable;
      $("table-btn").textContent = showTable ? "그래프만 보기" : "표로 보기"; $("table-btn").setAttribute("aria-expanded", showTable);
    });
  }
  if ($("refresh")) $("refresh").addEventListener("click", () => loadStats(true));
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => {
    if (cache.slots) renderFlow(cache.slots); if (cache.trend) renderTrend(cache.trend); if (cache.heat) renderHeat(cache.heat);
    if (cache.wx) renderWx(cache.wx); }, 150); });

  // 카카오톡 안 브라우저: 홈 화면에 추가가 안 되므로 바깥 브라우저로 여는 안내 (회원 화면만)
  if (!ADMIN && /KAKAOTALK/i.test(navigator.userAgent) && !sessionStorage.getItem("kakao-hide")) {
    const box = document.createElement("div");
    box.className = "card inapp";
    box.innerHTML = `<button class="x" aria-label="닫기">×</button>
      <b>카카오톡 안에서 열었어요</b>
      <p>홈 화면에 아이콘을 만들려면 사파리(아이폰)나 크롬(안드로이드)으로 여세요.</p>
      <button class="btn open">다른 브라우저로 열기</button>
      <p class="hint">버튼이 안 되면 카카오톡 화면의 메뉴(⋮ 또는 공유)에서 '다른 브라우저로 열기'를 누르세요.</p>`;
    box.querySelector(".open").addEventListener("click", () => {
      location.href = "kakaotalk://web/openExternal?url=" + encodeURIComponent(location.href);
    });
    box.querySelector(".x").addEventListener("click", () => { sessionStorage.setItem("kakao-hide", "1"); box.remove(); });
    document.querySelector(".wrap").prepend(box);
  }

  if (PAGE !== "stats") startLive();                 // 지금 인원 (관계자는 점검 칸)
  if (PAGE === "stats") loadStats();                 // 통계는 열 때 한 번만
  if (ADMIN) loadTrend();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
})();
