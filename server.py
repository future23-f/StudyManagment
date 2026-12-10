"""Study Management - local study tracking platform.

Run:  python server.py   then open http://127.0.0.1:8000
Uses only the Python standard library. All data lives in ./data:
  data/study.db           SQLite database (subjects, materials, sessions, topics)
  data/files/<subject>/   uploaded materials
"""
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import sys
import threading
import uuid
import webbrowser
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
FILES_DIR = DATA_DIR / "files"
DB_PATH = DATA_DIR / "study.db"
STATIC_DIR = ROOT / "static"

HOST = os.environ.get("STUDY_HOST", "127.0.0.1")
PORT = int(os.environ.get("STUDY_PORT", "8000"))
MAX_UPLOAD = 500 * 1024 * 1024  # 500 MB per file
SECTIONS = ("notes", "papers", "other")

db_lock = threading.Lock()


# --------------------------------------------------------------------------- db
def connect():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    DATA_DIR.mkdir(exist_ok=True)
    FILES_DIR.mkdir(exist_ok=True)
    with connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS subjects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                color TEXT DEFAULT '#4f46e5',
                exam_date TEXT,
                goal_hours REAL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS materials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                section TEXT NOT NULL,
                original_name TEXT NOT NULL,
                stored_name TEXT NOT NULL,
                size INTEGER NOT NULL,
                mime TEXT,
                uploaded_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                minutes INTEGER NOT NULL,
                note TEXT DEFAULT '',
                day TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS topics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                done INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            """
        )
        # migration: study-plan tasks get an optional planned date
        cols = {r[1] for r in conn.execute("PRAGMA table_info(topics)")}
        if "due_date" not in cols:
            conn.execute("ALTER TABLE topics ADD COLUMN due_date TEXT")


def valid_date(value):
    if not value:
        return None
    try:
        return date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        raise ApiError(400, "Invalid date")


DB = None


def q(sql, params=(), one=False):
    with db_lock:
        cur = DB.execute(sql, params)
        rows = [dict(r) for r in cur.fetchall()]
        DB.commit()
    return (rows[0] if rows else None) if one else rows


def execute(sql, params=()):
    with db_lock:
        cur = DB.execute(sql, params)
        DB.commit()
        return cur.lastrowid


def now():
    return datetime.now().isoformat(timespec="seconds")


def safe_filename(name):
    name = os.path.basename(name.replace("\\", "/")).strip()
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    return name[:180] or "file"


def subject_dir(subject_id, section):
    return FILES_DIR / str(int(subject_id)) / section


# ----------------------------------------------------------------- api helpers
class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def require_subject(sid):
    s = q("SELECT * FROM subjects WHERE id = ?", (sid,), one=True)
    if not s:
        raise ApiError(404, "Subject not found")
    return s


def subject_summary(s):
    sid = s["id"]
    counts = {sec: 0 for sec in SECTIONS}
    for r in q("SELECT section, COUNT(*) c FROM materials WHERE subject_id=? GROUP BY section", (sid,)):
        counts[r["section"]] = r["c"]
    mins = q("SELECT COALESCE(SUM(minutes),0) m FROM sessions WHERE subject_id=?", (sid,), one=True)["m"]
    t = q("SELECT COUNT(*) total, COALESCE(SUM(done),0) done FROM topics WHERE subject_id=?", (sid,), one=True)
    last = q("SELECT MAX(day) d FROM sessions WHERE subject_id=?", (sid,), one=True)["d"]
    return {**s, "counts": counts, "minutes": mins, "topics_total": t["total"],
            "topics_done": t["done"], "last_studied": last}


def stats():
    today = date.today()
    days = []
    for i in range(13, -1, -1):
        d = (today - timedelta(days=i)).isoformat()
        m = q("SELECT COALESCE(SUM(minutes),0) m FROM sessions WHERE day=?", (d,), one=True)["m"]
        days.append({"day": d, "minutes": m})
    studied = {r["day"] for r in q("SELECT DISTINCT day FROM sessions")}
    streak, d = 0, today
    if today.isoformat() not in studied:
        d = today - timedelta(days=1)  # streak still alive if you studied yesterday
    while d.isoformat() in studied:
        streak += 1
        d -= timedelta(days=1)
    week_start = (today - timedelta(days=6)).isoformat()
    return {
        "total_minutes": q("SELECT COALESCE(SUM(minutes),0) m FROM sessions", one=True)["m"],
        "week_minutes": q("SELECT COALESCE(SUM(minutes),0) m FROM sessions WHERE day>=?", (week_start,), one=True)["m"],
        "today_minutes": days[-1]["minutes"],
        "materials": q("SELECT COUNT(*) c FROM materials", one=True)["c"],
        "streak": streak,
        "days": days,
        "recent": q(
            """SELECT se.*, su.name subject_name, su.color subject_color
               FROM sessions se JOIN subjects su ON su.id = se.subject_id
               ORDER BY se.day DESC, se.id DESC LIMIT 8"""
        ),
        "plan": q(
            """SELECT t.*, su.name subject_name, su.color subject_color
               FROM topics t JOIN subjects su ON su.id = t.subject_id
               WHERE t.done = 0
               ORDER BY t.due_date IS NULL, t.due_date, t.id LIMIT 8"""
        ),
    }


# --------------------------------------------------------------------- handler
class Handler(BaseHTTPRequestHandler):
    server_version = "StudyManagement/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), fmt % args))

    # ---- responses
    def send_json(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, mime=None, download_name=None, inline=True):
        size = path.stat().st_size
        self.send_response(200)
        self.send_header("Content-Type", mime or mimetypes.guess_type(str(path))[0] or "application/octet-stream")
        self.send_header("Content-Length", str(size))
        self.send_header("X-Content-Type-Options", "nosniff")
        if download_name:
            disp = "inline" if inline else "attachment"
            self.send_header("Content-Disposition", f"{disp}; filename*=UTF-8''{quote(download_name)}")
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile, 1024 * 256)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1024 * 1024:
            raise ApiError(413, "Request too large")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw or b"{}")
        except json.JSONDecodeError:
            raise ApiError(400, "Invalid JSON")

    # ---- dispatch
    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_PATCH(self):
        self.dispatch("PATCH")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        url = urlparse(self.path)
        path = url.path
        query = parse_qs(url.query)
        try:
            if path.startswith("/api/"):
                return self.api(method, path[5:].strip("/").split("/"), query)
            if method != "GET":
                raise ApiError(405, "Method not allowed")
            return self.static(path)
        except ApiError as e:
            self.send_json({"error": e.message}, e.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # pragma: no cover
            import traceback
            traceback.print_exc()
            try:
                self.send_json({"error": f"Server error: {e}"}, 500)
            except Exception:
                pass

    def static(self, path):
        rel = unquote(path).lstrip("/") or "index.html"
        target = (STATIC_DIR / rel).resolve()
        if STATIC_DIR not in target.parents and target != STATIC_DIR:
            raise ApiError(404, "Not found")
        if not target.is_file():
            target = STATIC_DIR / "index.html"
        self.send_file(target)

    # ---- API routes
    def api(self, m, parts, query):
        n = len(parts)

        if parts == ["stats"] and m == "GET":
            return self.send_json(stats())

        if parts[0] == "subjects":
            if n == 1 and m == "GET":
                subs = q("SELECT * FROM subjects ORDER BY name COLLATE NOCASE")
                return self.send_json([subject_summary(s) for s in subs])
            if n == 1 and m == "POST":
                b = self.read_json()
                name = (b.get("name") or "").strip()
                if not name:
                    raise ApiError(400, "Name is required")
                sid = execute(
                    "INSERT INTO subjects(name, description, color, exam_date, goal_hours, created_at) VALUES (?,?,?,?,?,?)",
                    (name[:120], (b.get("description") or "")[:1000], b.get("color") or "#4b5563",
                     b.get("exam_date") or None, float(b.get("goal_hours") or 0), now()),
                )
                return self.send_json(require_subject(sid), 201)

            sid = self.int_id(parts[1])
            if n == 2:
                if m == "GET":
                    s = subject_summary(require_subject(sid))
                    s["materials"] = q("SELECT * FROM materials WHERE subject_id=? ORDER BY uploaded_at DESC", (sid,))
                    s["sessions"] = q("SELECT * FROM sessions WHERE subject_id=? ORDER BY day DESC, id DESC", (sid,))
                    s["topics"] = q(
                        "SELECT * FROM topics WHERE subject_id=? ORDER BY done, due_date IS NULL, due_date, id", (sid,))
                    return self.send_json(s)
                if m == "PUT":
                    s = require_subject(sid)
                    b = self.read_json()
                    name = (b.get("name", s["name"]) or "").strip()
                    if not name:
                        raise ApiError(400, "Name is required")
                    execute(
                        "UPDATE subjects SET name=?, description=?, color=?, exam_date=?, goal_hours=? WHERE id=?",
                        (name[:120], (b.get("description", s["description"]) or "")[:1000],
                         b.get("color", s["color"]), b.get("exam_date", s["exam_date"]) or None,
                         float(b.get("goal_hours", s["goal_hours"]) or 0), sid),
                    )
                    return self.send_json(require_subject(sid))
                if m == "DELETE":
                    require_subject(sid)
                    execute("DELETE FROM subjects WHERE id=?", (sid,))
                    shutil.rmtree(FILES_DIR / str(sid), ignore_errors=True)
                    return self.send_json({"ok": True})

            if n == 3 and parts[2] == "materials" and m == "POST":
                return self.upload(sid, query)
            if n == 3 and parts[2] == "sessions" and m == "POST":
                require_subject(sid)
                b = self.read_json()
                minutes = int(b.get("minutes") or 0)
                if minutes <= 0 or minutes > 24 * 60:
                    raise ApiError(400, "Minutes must be between 1 and 1440")
                day = b.get("day") or date.today().isoformat()
                try:
                    date.fromisoformat(day)
                except ValueError:
                    raise ApiError(400, "Invalid date")
                rid = execute("INSERT INTO sessions(subject_id, minutes, note, day, created_at) VALUES (?,?,?,?,?)",
                              (sid, minutes, (b.get("note") or "")[:500], day, now()))
                return self.send_json(q("SELECT * FROM sessions WHERE id=?", (rid,), one=True), 201)
            if n == 3 and parts[2] == "topics" and m == "POST":
                require_subject(sid)
                b = self.read_json()
                title = (b.get("title") or "").strip()
                if not title:
                    raise ApiError(400, "Title is required")
                rid = execute("INSERT INTO topics(subject_id, title, due_date, created_at) VALUES (?,?,?,?)",
                              (sid, title[:300], valid_date(b.get("due_date")), now()))
                return self.send_json(q("SELECT * FROM topics WHERE id=?", (rid,), one=True), 201)

        if parts[0] == "materials" and n >= 2:
            mid = self.int_id(parts[1])
            mat = q("SELECT * FROM materials WHERE id=?", (mid,), one=True)
            if not mat:
                raise ApiError(404, "File not found")
            fpath = subject_dir(mat["subject_id"], mat["section"]) / mat["stored_name"]
            if n == 3 and parts[2] == "file" and m == "GET":
                if not fpath.is_file():
                    raise ApiError(404, "File is missing on disk")
                inline = "download" not in query
                return self.send_file(fpath, mat["mime"], mat["original_name"], inline)
            if n == 2 and m == "PATCH":
                b = self.read_json()
                section = b.get("section", mat["section"])
                name = safe_filename(b.get("name", mat["original_name"]))
                if section not in SECTIONS:
                    raise ApiError(400, "Invalid section")
                if section != mat["section"]:
                    dest = subject_dir(mat["subject_id"], section)
                    dest.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(fpath), str(dest / mat["stored_name"]))
                execute("UPDATE materials SET section=?, original_name=? WHERE id=?", (section, name, mid))
                return self.send_json(q("SELECT * FROM materials WHERE id=?", (mid,), one=True))
            if n == 2 and m == "DELETE":
                execute("DELETE FROM materials WHERE id=?", (mid,))
                try:
                    fpath.unlink()
                except FileNotFoundError:
                    pass
                return self.send_json({"ok": True})

        if parts[0] == "sessions" and n == 2 and m == "DELETE":
            execute("DELETE FROM sessions WHERE id=?", (self.int_id(parts[1]),))
            return self.send_json({"ok": True})

        if parts[0] == "topics" and n == 2:
            tid = self.int_id(parts[1])
            if m == "PATCH":
                b = self.read_json()
                t = q("SELECT * FROM topics WHERE id=?", (tid,), one=True)
                if not t:
                    raise ApiError(404, "Topic not found")
                due = valid_date(b["due_date"]) if "due_date" in b else t["due_date"]
                execute("UPDATE topics SET done=?, title=?, due_date=? WHERE id=?",
                        (1 if b.get("done", t["done"]) else 0, (b.get("title") or t["title"])[:300], due, tid))
                return self.send_json(q("SELECT * FROM topics WHERE id=?", (tid,), one=True))
            if m == "DELETE":
                execute("DELETE FROM topics WHERE id=?", (tid,))
                return self.send_json({"ok": True})

        raise ApiError(404, "Unknown endpoint")

    def int_id(self, s):
        if not s.isdigit():
            raise ApiError(400, "Invalid id")
        return int(s)

    def upload(self, sid, query):
        require_subject(sid)
        section = (query.get("section") or [""])[0]
        if section not in SECTIONS:
            raise ApiError(400, "Invalid section")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise ApiError(400, "Empty file")
        if length > MAX_UPLOAD:
            raise ApiError(413, "File too large (max 500 MB)")
        original = safe_filename(unquote(self.headers.get("X-Filename") or "file"))
        stored = f"{uuid.uuid4().hex}_{original}"
        dest_dir = subject_dir(sid, section)
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / stored
        remaining = length
        try:
            with open(dest, "wb") as f:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 256, remaining))
                    if not chunk:
                        raise ApiError(400, "Upload interrupted")
                    f.write(chunk)
                    remaining -= len(chunk)
        except Exception:
            dest.unlink(missing_ok=True)
            raise
        mime = self.headers.get("Content-Type") or mimetypes.guess_type(original)[0] or "application/octet-stream"
        if mime == "application/octet-stream":
            mime = mimetypes.guess_type(original)[0] or mime
        mid = execute(
            "INSERT INTO materials(subject_id, section, original_name, stored_name, size, mime, uploaded_at) VALUES (?,?,?,?,?,?,?)",
            (sid, section, original, stored, length, mime, now()),
        )
        return self.send_json(q("SELECT * FROM materials WHERE id=?", (mid,), one=True), 201)


def main():
    global DB
    init_db()
    DB = connect()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    url = f"http://{HOST}:{PORT}"
    print(f"Study Management running at {url}  (Ctrl+C to stop)")
    print(f"Data folder: {DATA_DIR}")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
