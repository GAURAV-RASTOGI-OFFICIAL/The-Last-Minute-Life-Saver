from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
import base64
import hashlib
import hmac
import json
import os
import secrets
import smtplib
import sqlite3
import ssl
import time

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "lifesaver.db"
HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "5177"))


def connect_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with connect_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS reset_tokens (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                used_at INTEGER,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS email_outbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recipient TEXT NOT NULL,
                subject TEXT NOT NULL,
                body TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            """
        )


def now():
    return int(time.time())


def json_response(handler, status, payload):
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def read_json(handler):
    length = int(handler.headers.get("Content-Length", "0"))
    if length == 0:
        return {}
    return json.loads(handler.rfile.read(length).decode("utf-8"))


def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000)
    return "pbkdf2_sha256$200000${}${}".format(
        base64.b64encode(salt).decode("ascii"),
        base64.b64encode(digest).decode("ascii"),
    )


def verify_password(password, stored):
    try:
        _, iterations, salt_b64, digest_b64 = stored.split("$", 3)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, int(iterations))
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def public_user(row):
    return {"id": row["id"], "name": row["name"], "email": row["email"]}


def create_session(conn, user_id):
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
        (token, user_id, now() + 60 * 60 * 24 * 14, now()),
    )
    return token


def send_reset_email(recipient, token):
    reset_url = f"http://{HOST}:{PORT}/?reset_token={token}"
    subject = "Reset your LifeSaver AI password"
    body = (
        "Use this secure reset link to choose a new password:\n\n"
        f"{reset_url}\n\n"
        "This link expires in 30 minutes."
    )
    status = "queued-local"

    smtp_host = os.environ.get("SMTP_HOST")
    smtp_port = int(os.environ.get("SMTP_PORT", "587"))
    smtp_user = os.environ.get("SMTP_USER")
    smtp_pass = os.environ.get("SMTP_PASS")
    smtp_from = os.environ.get("SMTP_FROM", smtp_user or "lifesaver@localhost")

    if smtp_host and smtp_user and smtp_pass:
        message = f"From: {smtp_from}\r\nTo: {recipient}\r\nSubject: {subject}\r\n\r\n{body}"
        context = ssl.create_default_context()
        with smtplib.SMTP(smtp_host, smtp_port) as server:
            server.starttls(context=context)
            server.login(smtp_user, smtp_pass)
            server.sendmail(smtp_from, [recipient], message)
        status = "sent"
    else:
        print("\n--- LifeSaver AI reset email ---")
        print(f"To: {recipient}")
        print(body)
        print("--- end reset email ---\n")

    with connect_db() as conn:
        conn.execute(
            "INSERT INTO email_outbox (recipient, subject, body, status, created_at) VALUES (?, ?, ?, ?, ?)",
            (recipient, subject, body, status, now()),
        )
    return reset_url


class Handler(SimpleHTTPRequestHandler):

    def guess_type(self, path):
        if path.endswith(".js"):
            return "text/javascript; charset=utf-8"
        if path.endswith(".css"):
            return "text/css; charset=utf-8"
        return super().guess_type(path)
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/signup":
                return self.signup()
            if path == "/api/login":
                return self.login()
            if path == "/api/forgot-password":
                return self.forgot_password()
            if path == "/api/reset-password":
                return self.reset_password()
            json_response(self, 404, {"error": "Endpoint not found"})
        except sqlite3.IntegrityError:
            json_response(self, 409, {"error": "An account with that email already exists."})
        except Exception as exc:
            json_response(self, 500, {"error": str(exc)})

    def do_GET(self):
        if urlparse(self.path).path == "/api/me":
            return self.me()
        return super().do_GET()

    def current_user(self):
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return None
        token = auth.removeprefix("Bearer ").strip()
        with connect_db() as conn:
            row = conn.execute(
                """
                SELECT users.* FROM sessions
                JOIN users ON users.id = sessions.user_id
                WHERE sessions.token = ? AND sessions.expires_at > ?
                """,
                (token, now()),
            ).fetchone()
            return row

    def signup(self):
        data = read_json(self)
        name = data.get("name", "").strip()
        email = data.get("email", "").strip().lower()
        password = data.get("password", "")
        if len(name) < 2 or "@" not in email or len(password) < 8:
            return json_response(self, 400, {"error": "Enter a name, valid email, and 8+ character password."})
        with connect_db() as conn:
            cur = conn.execute(
                "INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
                (name, email, hash_password(password), now()),
            )
            token = create_session(conn, cur.lastrowid)
            user = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        json_response(self, 201, {"token": token, "user": public_user(user)})

    def login(self):
        data = read_json(self)
        email = data.get("email", "").strip().lower()
        password = data.get("password", "")
        with connect_db() as conn:
            user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
            if not user or not verify_password(password, user["password_hash"]):
                return json_response(self, 401, {"error": "Invalid email or password."})
            token = create_session(conn, user["id"])
        json_response(self, 200, {"token": token, "user": public_user(user)})

    def me(self):
        user = self.current_user()
        if not user:
            return json_response(self, 401, {"error": "Not authenticated."})
        json_response(self, 200, {"user": public_user(user)})

    def forgot_password(self):
        data = read_json(self)
        email = data.get("email", "").strip().lower()
        with connect_db() as conn:
            user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
            if user:
                token = secrets.token_urlsafe(32)
                conn.execute(
                    "INSERT INTO reset_tokens (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                    (token, user["id"], now() + 60 * 30, now()),
                )
            else:
                token = None
        reset_url = send_reset_email(email, token) if token else None
        json_response(
            self,
            200,
            {
                "message": "If that email exists, a reset link has been sent.",
                "devResetUrl": reset_url,
            },
        )

    def reset_password(self):
        data = read_json(self)
        token = data.get("token", "").strip()
        password = data.get("password", "")
        if len(password) < 8:
            return json_response(self, 400, {"error": "Password must be at least 8 characters."})
        with connect_db() as conn:
            row = conn.execute(
                "SELECT * FROM reset_tokens WHERE token = ? AND used_at IS NULL AND expires_at > ?",
                (token, now()),
            ).fetchone()
            if not row:
                return json_response(self, 400, {"error": "Reset token is invalid or expired."})
            conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (hash_password(password), row["user_id"]),
            )
            conn.execute("UPDATE reset_tokens SET used_at = ? WHERE token = ?", (now(), token))
        json_response(self, 200, {"message": "Password updated. You can log in now."})


if __name__ == "__main__":
    init_db()
    print(f"LifeSaver AI running at http://{HOST}:{PORT}/")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
