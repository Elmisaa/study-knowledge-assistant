CREATE TABLE updates (
    id INTEGER PRIMARY KEY,
    lease TEXT NOT NULL,
    locked_until INTEGER NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1)),
    expires_at INTEGER NOT NULL
);
CREATE INDEX updates_expiration ON updates(expires_at);

CREATE TABLE drafts (
    id INTEGER PRIMARY KEY,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','saving','saved','canceled')),
    actions TEXT NOT NULL,
    holder INTEGER,
    locked_until INTEGER,
    expires_at INTEGER NOT NULL
);
CREATE INDEX drafts_expiration ON drafts(expires_at);
