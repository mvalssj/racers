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

-- melhor volta de cada piloto em cada pista, gravada como "fantasma" (posições a cada 50 ms)
CREATE TABLE IF NOT EXISTS ghosts (
    user_id    INTEGER NOT NULL REFERENCES users(id),
    track_id   TEXT NOT NULL,
    car_id     TEXT NOT NULL,
    time_ms    INTEGER NOT NULL,
    sectors    TEXT NOT NULL,      -- JSON [s1, s2, s3, s4] em ms
    data       TEXT NOT NULL,      -- JSON [[t, x, z, h, f], ...]
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, track_id)
);

-- avisos para o lobby ("Fulano bateu seu tempo")
CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    text       TEXT NOT NULL,
    seen       INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, seen);

-- perfil do piloto: pintura e número escolhidos, recordes pessoais que não são voltas
CREATE TABLE IF NOT EXISTS profiles (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id),
    paint      TEXT,
    number     INTEGER,
    title      TEXT,
    best_drift INTEGER NOT NULL DEFAULT 0
);

-- passe da temporada: XP de cada piloto em cada temporada (as recompensas saem do nível)
CREATE TABLE IF NOT EXISTS season_xp (
    user_id INTEGER NOT NULL REFERENCES users(id),
    season  INTEGER NOT NULL,
    xp      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, season)
);
CREATE INDEX IF NOT EXISTS idx_season_xp ON season_xp(season, xp);

-- progresso das missões diárias (period = dAAAA-MM-DD) e semanais (period = wAAAA-SS)
CREATE TABLE IF NOT EXISTS missions (
    user_id  INTEGER NOT NULL REFERENCES users(id),
    period   TEXT NOT NULL,
    mission  TEXT NOT NULL,
    progress REAL NOT NULL DEFAULT 0,
    done     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, period, mission)
);
"""

# colunas acrescentadas depois da primeira versão (bancos antigos ganham na inicialização)
CREATE_EXTRA = """
CREATE TABLE IF NOT EXISTS lap_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    track_id TEXT NOT NULL,
    car_id TEXT NOT NULL,
    time_ms INTEGER NOT NULL,
    record_ms INTEGER,
    sectors TEXT,
    clean INTEGER NOT NULL DEFAULT 0,
    ghost TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""

MIGRATIONS = [
    ("lap_times", "sectors", "TEXT"),             # JSON com os 4 setores da volta
    ("lap_times", "clean", "INTEGER NOT NULL DEFAULT 0"),   # volta sem bater no muro
    ("profiles", "tag", "TEXT"),                  # cor do nome na pista (recompensa da temporada)
    ("profiles", "plate", "TEXT"),                # estilo da placa de número (recompensa da temporada)
]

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


def execute_one(sql, args=()):
    """Escreve e devolve a 1ª linha do RETURNING, tudo dentro da trava de escrita (leitura e soma atômicas)."""
    with _write_lock:
        conn = get_db()
        row = conn.execute(sql, args).fetchone()
        conn.commit()
        return row


def init_app(app):
    app.teardown_appcontext(close_db)
    with app.app_context():
        conn = _connect()
        conn.executescript(SCHEMA)
        conn.executescript(CREATE_EXTRA)   # recordes em análise (anticheat)
        for table, col, decl in MIGRATIONS:
            cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            if col not in cols:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {decl}")
        conn.commit()
        conn.close()
