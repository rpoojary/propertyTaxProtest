-- Optional accounts: Google sign-in and the owner's record of last year's protest.
-- Only what the site needs is stored: the Google account ID, the email address,
-- sessions, and the "Last year's protest" answers the owner saves.
CREATE TABLE users (
  id          INTEGER PRIMARY KEY,
  google_sub  TEXT NOT NULL UNIQUE,
  email       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  last_login  INTEGER NOT NULL
);

-- Only a SHA-256 hash of each session token is stored.
CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE prior_records (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  county      TEXT NOT NULL,
  account     TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, county, account)
);
