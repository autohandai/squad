CREATE TABLE IF NOT EXISTS squad_download_counts (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT DEFAULT (datetime('now')),
    imported_count INTEGER NOT NULL DEFAULT 0
);
