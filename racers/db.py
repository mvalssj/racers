"""Banco SQLite (stdlib). Schema criado automaticamente na primeira execução."""
import sqlite3
import threading

from flask import current_app, g

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lap_times (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    track_id   TEXT NOT NULL,
    car_id     TEXT NOT NULL,
    time_ms    INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lap_track ON lap_times(track_id, time_ms);

CREATE TABLE IF NOT EXISTS race_results (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    race_id    TEXT NOT NULL,
    track_id   TEXT NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    car_id     TEXT NOT NULL,
    position   INTEGER,            -- NULL = não terminou
    total_ms   INTEGER,
    players    INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_race_user ON race_results(user_id);
"""

_write_lock = threading.Lock()


def _connect():
    conn = sqlite3.connect(current_app.config["DATABASE"], timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_db():
    if "db" not in g:
        g.db = _connect()
    return g.db


def close_db(_exc=None):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def query(sql, args=(), one=False):
    rows = get_db().execute(sql, args).fetchall()
    return (rows[0] if rows else None) if one else rows


def execute(sql, args=()):
    with _write_lock:
        conn = get_db()
        cur = conn.execute(sql, args)
        conn.commit()
        return cur.lastrowid


def init_app(app):
    app.teardown_appcontext(close_db)
    with app.app_context():
        conn = _connect()
        conn.executescript(SCHEMA)
        conn.close()
