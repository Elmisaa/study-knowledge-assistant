ALTER TABLE updates RENAME TO telegram_updates_v1;

CREATE TABLE updates (
    id TEXT NOT NULL PRIMARY KEY,
    lease TEXT NOT NULL,
    locked_until INTEGER NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1)),
    expires_at INTEGER NOT NULL
);
INSERT INTO updates (id, lease, locked_until, finished, expires_at)
SELECT CAST(id AS TEXT), lease, locked_until, finished, expires_at FROM telegram_updates_v1;
DROP TABLE telegram_updates_v1;
CREATE INDEX updates_expiration ON updates(expires_at);

ALTER TABLE drafts RENAME TO telegram_drafts_v1;

CREATE TABLE drafts (
    id TEXT NOT NULL PRIMARY KEY,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','saving','saved','canceled')),
    actions TEXT NOT NULL,
    holder TEXT,
    locked_until INTEGER,
    expires_at INTEGER NOT NULL
);
INSERT INTO drafts (id, state, actions, holder, locked_until, expires_at)
SELECT CAST(id AS TEXT), state, actions, CAST(holder AS TEXT), locked_until, expires_at FROM telegram_drafts_v1;
DROP TABLE telegram_drafts_v1;
CREATE INDEX drafts_expiration ON drafts(expires_at);
