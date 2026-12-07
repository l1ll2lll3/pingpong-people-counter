-- 회원 통계를 미리 계산해 두는 표 (2026-12-07, Cloudflare 무료 한도 대책: docs/TEST.md 10장)
-- 운영: npx wrangler d1 execute pingpong-count --remote --file migrations/003_summary.sql
CREATE TABLE IF NOT EXISTS summary (
  key  TEXT PRIMARY KEY,   -- today(오늘 10분 단위) / heat(최근 30일 요일×시간대)
  data TEXT NOT NULL,      -- JSON
  at   INTEGER NOT NULL    -- 어디까지의 기록으로 계산했나 (UTC 초, 10분 칸 경계)
);
