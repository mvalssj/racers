from pathlib import Path

from flask import Flask
from flask_socketio import SocketIO

from config import Config

# async_mode "threading" + simple-websocket: sem eventlet/gevent, roda igual no Windows e no Linux.
socketio = SocketIO(async_mode="threading")


def create_app(config_class=Config):
    app = Flask(__name__, template_folder="../templates", static_folder="../static")
    app.config.from_object(config_class)
    Path(app.config["DATABASE"]).parent.mkdir(parents=True, exist_ok=True)

    from . import db, content
    db.init_app(app)
    content.init_app(app)

    from .auth import bp as auth_bp
    from .routes import bp as main_bp
    app.register_blueprint(auth_bp)
    app.register_blueprint(main_bp)

    socketio.init_app(app)
    from . import game  # noqa: F401  (registra os eventos do Socket.IO)
    game.start(app)

    return app
