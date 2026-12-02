"""Configuração central. Tudo pode ser sobrescrito por variáveis de ambiente."""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


class Config:
    SECRET_KEY = os.environ.get("RACERS_SECRET_KEY", "troque-esta-chave-em-producao")
    DATABASE = os.environ.get("RACERS_DATABASE", str(BASE_DIR / "instance" / "racers.db"))
    CONTENT_DIR = os.environ.get("RACERS_CONTENT_DIR", str(BASE_DIR / "content"))

    # Ex.: "empresa.com.br,outra.com.br". Vazio = qualquer e-mail pode se cadastrar.
    ALLOWED_EMAIL_DOMAINS = [
        d.strip().lower()
        for d in os.environ.get("RACERS_ALLOWED_EMAIL_DOMAINS", "").split(",")
        if d.strip()
    ]

    MAX_PLAYERS_PER_ROOM = int(os.environ.get("RACERS_MAX_PLAYERS_PER_ROOM", "12"))
    DEFAULT_LAPS = int(os.environ.get("RACERS_DEFAULT_LAPS", "3"))
    # Depois que o 1º termina, quanto tempo os outros têm para cruzar a linha.
    FINISH_GRACE_SECONDS = int(os.environ.get("RACERS_FINISH_GRACE_SECONDS", "45"))
    SNAPSHOT_HZ = int(os.environ.get("RACERS_SNAPSHOT_HZ", "20"))

    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SECURE = os.environ.get("RACERS_SECURE_COOKIES", "0") == "1"
