"""Configuração central. Tudo pode ser sobrescrito por variáveis de ambiente."""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def _secret_key():
    """Chave que assina o login. Ordem: variável RACERS_SECRET_KEY; senão instance/secret_key (gerada
    aleatoriamente na 1ª execução e fora do git). Nunca um valor fixo no código: o repositório é público."""
    env = os.environ.get("RACERS_SECRET_KEY", "").strip()
    # valores de exemplo (públicos no repositório) não valem como chave
    if env and env != "troque-esta-chave-em-producao" and not env.startswith("gere-com") and len(env) >= 16:
        return env
    import secrets
    path = BASE_DIR / "instance" / "secret_key"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_text().strip():
        return path.read_text().strip()
    key = secrets.token_hex(32)
    path.write_text(key)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return key


class Config:
    SECRET_KEY = _secret_key()
    DATABASE = os.environ.get("RACERS_DATABASE", str(BASE_DIR / "instance" / "racers.db"))
    CONTENT_DIR = os.environ.get("RACERS_CONTENT_DIR", str(BASE_DIR / "content"))

    # Ex.: "empresa.com.br,outra.com.br". Vazio = qualquer e-mail pode se cadastrar.
    ALLOWED_EMAIL_DOMAINS = [
        d.strip().lower()
        for d in os.environ.get("RACERS_ALLOWED_EMAIL_DOMAINS", "").split(",")
        if d.strip()
    ]

    # Quem pode aprovar recordes em análise (anticheat). Ex.: "ti@empresa.com.br,chefe@empresa.com.br"
    ADMIN_EMAILS = [e.strip().lower() for e in os.environ.get("RACERS_ADMIN_EMAILS", "").split(",") if e.strip()]

    MAX_PLAYERS_PER_ROOM = int(os.environ.get("RACERS_MAX_PLAYERS_PER_ROOM", "12"))
    DEFAULT_LAPS = int(os.environ.get("RACERS_DEFAULT_LAPS", "3"))
    # Depois que o 1º termina, quanto tempo os outros têm para cruzar a linha.
    FINISH_GRACE_SECONDS = int(os.environ.get("RACERS_FINISH_GRACE_SECONDS", "45"))
    SNAPSHOT_HZ = int(os.environ.get("RACERS_SNAPSHOT_HZ", "20"))

    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SECURE = os.environ.get("RACERS_SECURE_COOKIES", "0") == "1"
