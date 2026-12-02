"""Ponto de entrada.

Desenvolvimento:  python app.py
Produção (Linux): gunicorn -w 1 --threads 50 -b 127.0.0.1:8000 app:app
"""
import os

from racers import create_app, socketio

app = create_app()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    socketio.run(app, host="0.0.0.0", port=port, debug=True, allow_unsafe_werkzeug=True)
