"""Cadastro e login por e-mail e senha."""
import re
from functools import wraps

from flask import (Blueprint, current_app, flash, g, redirect, render_template,
                   request, session, url_for)
from werkzeug.security import check_password_hash, generate_password_hash

from . import anticheat, db
from .content import store


def title_cars():
    """Dois carros da frota para a cena de abertura (sem o modelo 3D: o arquivo exige login)."""
    out = []
    for c in list(store().cars.values())[:6]:
        out.append({k: v for k, v in c.items() if k not in ("model_3d", "story", "credit")})
    import random
    random.shuffle(out)
    return out[:2]

bp = Blueprint("auth", __name__)
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def current_user():
    uid = session.get("uid")
    if uid is None:
        return None
    if "user" not in g:
        g.user = db.query("SELECT id, email, name FROM users WHERE id = ?", (uid,), one=True)
    return g.user


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if current_user() is None:
            return redirect(url_for("auth.login", next=request.path))
        return view(*args, **kwargs)
    return wrapped


@bp.app_context_processor
def inject_user():
    return {"user": current_user()}


@bp.route("/register", methods=["GET", "POST"])
def register():
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        domains = current_app.config["ALLOWED_EMAIL_DOMAINS"]

        error = None
        if not name or len(name) > 30:
            error = "Informe um nome de piloto (até 30 caracteres)."
        elif not EMAIL_RE.match(email):
            error = "E-mail inválido."
        elif domains and email.split("@")[1] not in domains:
            error = "Use o seu e-mail corporativo."
        elif len(password) < 6:
            error = "A senha precisa ter pelo menos 6 caracteres."
        elif db.query("SELECT 1 FROM users WHERE email = ?", (email,), one=True):
            error = "Este e-mail já está cadastrado."

        if error:
            flash(error, "error")
        else:
            uid = db.execute(
                "INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)",
                (email, name, generate_password_hash(password)),
            )
            session.clear()
            session["uid"] = uid
            session.permanent = True
            return redirect(url_for("main.lobby"))
    return render_template("register.html", title_cars=title_cars())


@bp.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "GET" and current_user() is not None:
        return redirect(url_for("main.lobby"))     # sessão lembrada: direto para o lobby
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        key = (request.remote_addr, email)
        if anticheat.login_blocked(key):
            flash("Muitas tentativas erradas. Espere 10 minutos e tente de novo.", "error")
            return render_template("login.html", title_cars=title_cars()), 429
        row = db.query("SELECT id, password_hash FROM users WHERE email = ?", (email,), one=True)
        if row and check_password_hash(row["password_hash"], password):
            anticheat.login_ok(key)
            session.clear()
            session["uid"] = row["id"]
            session.permanent = True
            nxt = request.args.get("next", "")
            safe = nxt.startswith("/") and not nxt.startswith("//") and "\\" not in nxt
            return redirect(nxt if safe else url_for("main.lobby"))
        anticheat.login_failed(key)
        flash("E-mail ou senha incorretos.", "error")
    return render_template("login.html", title_cars=title_cars())


@bp.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("auth.login"))
