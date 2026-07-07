-- Custom data migration (drizzle-kit generate --custom):
-- GDPR minimization F7 — keep birth YEAR only, then 0003 drops the full date column.
UPDATE `officers`
SET `birth_year` = CAST(substr(`birth_date`, 1, 4) AS INTEGER)
WHERE `birth_date` IS NOT NULL
  AND substr(`birth_date`, 1, 4) GLOB '[0-9][0-9][0-9][0-9]';
