// Keep this in sync with schema.sql. The build embeds SQL in the compiled module.
export const SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS terms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  campus TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  timezone TEXT NOT NULL,
  data_source TEXT NOT NULL,
  data_updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  subject TEXT NOT NULL,
  number TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  credits DOUBLE PRECISION
);

CREATE INDEX IF NOT EXISTS courses_subject_number_idx ON courses (subject, number);
CREATE INDEX IF NOT EXISTS courses_code_idx ON courses (code);

CREATE TABLE IF NOT EXISTS course_requirements (
  code TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  number TEXT NOT NULL,
  title TEXT NOT NULL,
  credits TEXT,
  description TEXT,
  prereq_text TEXT,
  prereq_expr JSONB,
  prerequisites JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusion_text TEXT,
  exclusions JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS course_requirements_subject_number_idx ON course_requirements (subject, number);


CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES terms (id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  component TEXT NOT NULL,
  instructors JSONB NOT NULL DEFAULT '[]'::jsonb,
  delivery_mode TEXT NOT NULL,
  time_status TEXT NOT NULL,
  workday_url TEXT,
  workday_link_status TEXT NOT NULL,
  workday_verified_at TEXT,
  data_source TEXT NOT NULL,
  data_updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sections_term_course_idx ON sections (term_id, course_id);
CREATE INDEX IF NOT EXISTS sections_course_idx ON sections (course_id);

CREATE TABLE IF NOT EXISTS section_meetings (
  id TEXT PRIMARY KEY,
  section_id TEXT NOT NULL REFERENCES sections (id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  excluded_dates JSONB NOT NULL DEFAULT '[]'::jsonb,
  location TEXT
);

CREATE INDEX IF NOT EXISTS section_meetings_section_idx ON section_meetings (section_id);

CREATE TABLE IF NOT EXISTS catalog_imports (
  id BIGSERIAL PRIMARY KEY,
  source_file TEXT NOT NULL,
  campus TEXT,
  term_name TEXT,
  complete BOOLEAN NOT NULL,
  expected_sections INTEGER,
  imported_sections INTEGER NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS anonymous_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS anonymous_sessions_expires_at_idx ON anonymous_sessions (expires_at);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  session_token_hash TEXT NOT NULL REFERENCES anonymous_sessions (token_hash) ON DELETE CASCADE,
  name TEXT NOT NULL,
  term_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS schedules_session_term_idx ON schedules (session_token_hash, term_id);

CREATE TABLE IF NOT EXISTS schedule_items (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules (id) ON DELETE CASCADE,
  section_id TEXT NOT NULL,
  color TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  UNIQUE (schedule_id, section_id)
);

CREATE INDEX IF NOT EXISTS schedule_items_schedule_position_idx ON schedule_items (schedule_id, position);
`;
