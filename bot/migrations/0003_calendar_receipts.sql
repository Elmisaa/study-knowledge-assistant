ALTER TABLE drafts ADD COLUMN saved_paths TEXT;
ALTER TABLE drafts ADD COLUMN receipt TEXT;

CREATE TABLE clarifications (
    id TEXT PRIMARY KEY NOT NULL,
    input TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
