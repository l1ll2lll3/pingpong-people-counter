-- 탁구장 인원 D1 스키마 (새로 만들 때 전체 실행)
-- 새 DB: npx wrangler d1 execute pingpong-count --local --file schema.sql   (운영은 --remote)
-- 이미 만든 DB는 migrations/ 의 파일 중 아직 적용하지 않은 것만 실행한다.

-- 지금 값 (한 줄만)
CREATE TABLE IF NOT EXISTS latest (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  count   INTEGER,          -- 현재 인원 (정상일 때만, 아니면 NULL)
  status  TEXT NOT NULL,    -- ok / dark / starting / disconnected / slow / stopped / error
  updated INTEGER NOT NULL, -- 서버가 마지막으로 받은 시각 (UTC 초)
  since   INTEGER,          -- 지금 상태가 시작된 시각
  last_ok_count INTEGER,    -- 마지막으로 센 인원 (세지 못할 때 설명 한 줄에 시각과 함께 씀)
  last_ok_at    INTEGER,
  reason   TEXT,            -- 카메라 문제·오류의 원인 코드 (timeout, auth, frozen …)
  measured INTEGER,         -- 이 상태를 PC가 정한 시각 (= 받은 시각 - age)
  run      TEXT,            -- PC 프로그램 실행 이름 (재시작마다 바뀜)
  seq      INTEGER,         -- 그 실행 안의 순번 (늦게 도착한 옛 값은 버림)
  pc       TEXT,            -- PC 이름
  v        TEXT,            -- 프로그램 버전
  diag     TEXT,            -- 진단 정보 JSON (관계자 화면용)
  prev_run TEXT,            -- 바로 전에 보내던 실행 (두 대 동시 전송 감지)
  conflict_at INTEGER       -- 두 대 동시 전송을 마지막으로 감지한 시각
);

-- 10분 단위 집계. PC가 꺼져 있던 구간은 줄이 없다 (0명과 "모름"을 구분)
CREATE TABLE IF NOT EXISTS slots (
  start INTEGER PRIMARY KEY,         -- 10분 구간 시작 (UTC 초, 600의 배수)
  n     INTEGER NOT NULL DEFAULT 0,  -- 받은 정상 값 수 (15초 간격이면 최대 40)
  sum   INTEGER NOT NULL DEFAULT 0,  -- 인원 합계 → 평균 = sum / n
  max   INTEGER,                     -- 가장 많았을 때
  min   INTEGER,                     -- 가장 적었을 때
  down  INTEGER NOT NULL DEFAULT 0,  -- 카메라 문제 보고 수 (15초에 1번)
  dark  INTEGER NOT NULL DEFAULT 0   -- 불 꺼짐 보고 수 (평균에 0명으로 넣지 않음)
);

-- 상태 변화 기록 (바뀔 때만 한 줄, 관계자 화면)
CREATE TABLE IF NOT EXISTS events (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  at   INTEGER NOT NULL,   -- 일이 일어난 시각 (UTC 초)
  kind TEXT NOT NULL,      -- state / gap / start / conflict
  data TEXT                -- JSON
);
CREATE INDEX IF NOT EXISTS events_at ON events (at);

-- 회원 통계를 미리 계산해 둔 것 (탁구장 PC가 보낼 때 10분·1시간마다 갱신, 회원은 이것만 읽음)
CREATE TABLE IF NOT EXISTS summary (
  key  TEXT PRIMARY KEY,   -- today(오늘 10분 단위) / heat(최근 30일 요일×시간대) / weather(날씨와 인원) / holidays(공휴일 목록)
  data TEXT NOT NULL,      -- JSON
  at   INTEGER NOT NULL    -- 어디까지의 기록으로 계산했나 (UTC 초, 10분 칸 경계)
);
-- 홍제동 날씨 1시간마다 (Worker 예약 실행, Open-Meteo)
CREATE TABLE IF NOT EXISTS weather (
  hour   INTEGER PRIMARY KEY,  -- 정시 (UTC 초, 3600의 배수)
  temp   REAL,                 -- 기온 °C
  precip REAL,                 -- 강수량 mm (Open-Meteo current.precipitation)
  code   INTEGER,              -- 날씨 코드 (WMO: 0 맑음, 61 비, 71 눈 …)
  at     INTEGER NOT NULL      -- 받은 시각 (UTC 초)
);
