-- 홍제동 날씨를 1시간마다 기록 (2026-12-07 사용자 요청: 날씨에 따라 오는 사람 수가 다른지 보려고)
-- 운영: npx wrangler d1 execute pingpong-count --remote --file migrations/004_weather.sql
CREATE TABLE IF NOT EXISTS weather (
  hour   INTEGER PRIMARY KEY,  -- 정시 (UTC 초, 3600의 배수)
  temp   REAL,                 -- 기온 °C
  precip REAL,                 -- 강수량 mm (Open-Meteo current.precipitation)
  code   INTEGER,              -- 날씨 코드 (WMO: 0 맑음, 61 비, 71 눈 …)
  at     INTEGER NOT NULL      -- 받은 시각 (UTC 초)
);
