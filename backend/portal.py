"""Local accounts, opaque session cookies and isolated Helios workspaces."""

import re
import secrets
import sqlite3
from collections import OrderedDict, deque
from contextlib import closing, contextmanager
from dataclasses import dataclass
from hashlib import scrypt, sha256
from hmac import compare_digest
from pathlib import Path
from threading import Lock
from time import monotonic, time
from uuid import uuid4
from weakref import WeakValueDictionary

from .planner import Planner
from .workspace import Workspace


SESSION_COOKIE = "helios_session"
DEMO_TTL = 24 * 60 * 60
ACCOUNT_TTL = 7 * DEMO_TTL
USERNAME = re.compile(r"[a-zA-Z0-9_.-]{3,32}\Z")
TOKEN_FORMAT = re.compile(r"[a-zA-Z0-9_-]{43}\Z")
AUTH_LIMIT = 12
AUTH_WINDOW = 60
RECENT_WORKSPACES = 16


class PortalError(Exception):
    def __init__(self, status, message, *, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


@dataclass(frozen=True)
class Session:
    mode: str
    workspace_id: str | None = None
    username: str | None = None

    @property
    def scope(self):
        return self.workspace_id or "local"

    def public(self):
        return {"mode": self.mode, "scope": self.scope,
                "user": {"username": self.username} if self.username else None}


LOCAL_SESSION = Session("local")


def _password_hash(password, salt):
    try:
        encoded = password.encode("utf-8")
    except UnicodeError as error:
        raise PortalError(422, "Enter a valid password.") from error
    return scrypt(encoded, salt=salt, n=2 ** 15, r=8, p=2,
                  maxmem=64 * 1024 * 1024, dklen=32)


def _token_hash(token):
    return sha256(token.encode("ascii")).digest()


class Portal:
    def __init__(self, root):
        self.root = Path(root) / "portal"
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.database = self.root / "sessions.sqlite3"
        self._workspaces = WeakValueDictionary()
        self._recent = OrderedDict()
        self._workspace_lock = Lock()
        self._attempts = OrderedDict()
        self._attempt_lock = Lock()
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS accounts (
                    id TEXT PRIMARY KEY,
                    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                    salt BLOB NOT NULL,
                    password_hash BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash BLOB PRIMARY KEY,
                    mode TEXT NOT NULL CHECK (mode IN ('account', 'demo')),
                    workspace_id TEXT NOT NULL,
                    expires_at INTEGER NOT NULL
                );
            """)

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.database, timeout=5)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def throttle(self, client, operation):
        key = client, operation
        now = monotonic()
        with self._attempt_lock:
            recent = self._attempts.setdefault(key, deque())
            self._attempts.move_to_end(key)
            while recent and recent[0] <= now - AUTH_WINDOW:
                recent.popleft()
            if len(recent) >= AUTH_LIMIT:
                raise PortalError(429, "Too many attempts. Try again in a minute.")
            recent.append(now)
            if len(self._attempts) > 1024:
                self._attempts.popitem(last=False)

    def resolve(self, token):
        if token is None:
            return LOCAL_SESSION
        if not TOKEN_FORMAT.fullmatch(token):
            return None
        with self.connection() as db:
            row = db.execute("""
                SELECT sessions.mode, sessions.workspace_id, accounts.username
                FROM sessions
                LEFT JOIN accounts ON sessions.mode = 'account' AND accounts.id = sessions.workspace_id
                WHERE token_hash = ? AND expires_at > ?
            """, (_token_hash(token), int(time()))).fetchone()
        if row is None or (row["mode"] == "account" and row["username"] is None):
            return None
        return Session(row["mode"], row["workspace_id"], row["username"])

    def _issue(self, db, session, previous_token):
        token = secrets.token_urlsafe(32)
        ttl = DEMO_TTL if session.mode == "demo" else ACCOUNT_TTL
        now = int(time())
        db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        if previous_token and TOKEN_FORMAT.fullmatch(previous_token):
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(previous_token),))
        db.execute("INSERT INTO sessions VALUES (?, ?, ?, ?)",
                   (_token_hash(token), session.mode, session.workspace_id, now + ttl))
        return session, token, ttl

    def register(self, username, password, previous_token):
        if not USERNAME.fullmatch(username):
            raise PortalError(422, "Use 3–32 letters, numbers, periods, dashes, or underscores for your username.")
        if not 8 <= len(password) <= 128:
            raise PortalError(422, "Use a password with 8–128 characters.")
        scope = uuid4().hex
        salt = secrets.token_bytes(16)
        password_hash = _password_hash(password, salt)
        with self.connection() as db:
            created = db.execute("""
                INSERT INTO accounts VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING
            """, (scope, username, salt, password_hash))
            if not created.rowcount:
                raise PortalError(409, "That username is already registered.")
            return self._issue(db, Session("account", scope, username), previous_token)

    def login(self, username, password, previous_token):
        if not USERNAME.fullmatch(username):
            raise PortalError(401, "The username or password is incorrect.")
        with self.connection() as db:
            account = db.execute("SELECT * FROM accounts WHERE username = ?", (username,)).fetchone()
        calculated = _password_hash(password, account["salt"] if account else bytes(16))
        expected = account["password_hash"] if account else bytes(32)
        if not compare_digest(calculated, expected) or account is None:
            raise PortalError(401, "The username or password is incorrect.")
        with self.connection() as db:
            return self._issue(db, Session("account", account["id"], account["username"]), previous_token)

    def demo(self, previous_token):
        current = self.resolve(previous_token)
        if current and current.mode == "demo":
            return current, None, None
        with self.connection() as db:
            return self._issue(db, Session("demo", uuid4().hex), previous_token)

    def logout(self, token):
        if token and TOKEN_FORMAT.fullmatch(token):
            with self.connection() as db:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))

    def workspace(self, session):
        key = session.mode, session.workspace_id
        with self._workspace_lock:
            workspace = self._workspaces.get(key)
            if workspace is None:
                workspace = Workspace(self.root / session.mode / session.workspace_id, Planner(local_only=True))
                self._workspaces[key] = workspace
            # Weak entries still retain the identity of a workspace while a request or mission holds it.
            self._recent[key] = workspace
            self._recent.move_to_end(key)
            if len(self._recent) > RECENT_WORKSPACES:
                self._recent.popitem(last=False)
        return workspace
