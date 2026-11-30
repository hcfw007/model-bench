CREATE TABLE tickets (
  id        BIGSERIAL PRIMARY KEY,
  title     TEXT NOT NULL,
  sev_code  SMALLINT NOT NULL,
  priority  TEXT
);

-- `priority` is the pre-2025 column, written only by the legacy backfill script.
CREATE TABLE audit_log (
  id       BIGSERIAL PRIMARY KEY,
  action   TEXT NOT NULL,
  payload  JSONB NOT NULL
);
