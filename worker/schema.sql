-- 탁구장 인원 D1 스키마
-- 적용: npx wrangler d1 execute pingpong-count --remote --file schema.sql   (이 Mac 시험은 --local)

-- 지금 값 (한 줄만)
CREATE TABLE IF NOT EXISTS latest (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  count   INTEGER,          -- 현재 인원 (끊김이면 NULL)
  status  TEXT NOT NULL,    -- ok / disconnected / starting
  updated INTEGER NOT NULL  -- 서버가 받은 시각 (UTC 초)
);

-- 10분 단위 집계. PC가 꺼져 있던 구간은 줄이 없다 (0명과 "모름"을 구분)
CREATE TABLE IF NOT EXISTS slots (
  start INTEGER PRIMARY KEY,         -- 10분 구간 시작 (UTC 초, 600의 배수)
  n     INTEGER NOT NULL DEFAULT 0,  -- 받은 정상 값 수 (15초 간격이면 최대 40)
  sum   INTEGER NOT NULL DEFAULT 0,  -- 인원 합계 → 평균 = sum / n
  max   INTEGER,                     -- 가장 많았을 때
  min   INTEGER,                     -- 가장 적었을 때
  down  INTEGER NOT NULL DEFAULT 0   -- 카메라 끊김 보고 수
);

-- 2026-12-06 추가: 마지막으로 센 값과 지금 상태가 시작된 시각
--   (이미 만든 DB는 아래 ALTER를 한 번만 실행. 새로 만들 때는 위 CREATE 뒤에 그대로 실행해도 됨)
ALTER TABLE latest ADD COLUMN since INTEGER;          -- 지금 상태(ok/disconnected/…)가 시작된 시각
ALTER TABLE latest ADD COLUMN last_ok_count INTEGER;  -- 마지막으로 센 인원
ALTER TABLE latest ADD COLUMN last_ok_at INTEGER;     -- 그 시각
