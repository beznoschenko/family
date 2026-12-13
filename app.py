"""Родовід — особистий сайт родинних дерев. FastAPI + SQLite."""
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import secrets
import shutil
import sqlite3
import sys
import tempfile
import time
import uuid
import zipfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

import gedcom

BASE = Path(__file__).parent
DATA = Path(os.environ.get("RODOVID_DATA", BASE / "data"))
FILES = DATA / "files"
DB = DATA / "rodovid.db"
AUTH = DATA / "auth.json"
MAX_UPLOAD = 40 * 1024 * 1024
SESSION_DAYS = 90

SCHEMA = """
CREATE TABLE IF NOT EXISTS trees(id INTEGER PRIMARY KEY, name TEXT NOT NULL, root_id INTEGER, created REAL);
CREATE TABLE IF NOT EXISTS persons(
  id INTEGER PRIMARY KEY, tree_id INTEGER NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
  surname TEXT DEFAULT '', given TEXT DEFAULT '', patronymic TEXT DEFAULT '', maiden TEXT DEFAULT '',
  sex TEXT DEFAULT '', birth_date TEXT DEFAULT '', birth_q TEXT DEFAULT 'exact',
  death_date TEXT DEFAULT '', death_q TEXT DEFAULT 'exact', deceased INTEGER DEFAULT 0,
  birth_place TEXT DEFAULT '', death_place TEXT DEFAULT '', burial_place TEXT DEFAULT '',
  bio TEXT DEFAULT '', photo_id INTEGER, facts TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS families(
  id INTEGER PRIMARY KEY, tree_id INTEGER NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
  p1 INTEGER REFERENCES persons(id) ON DELETE SET NULL, p2 INTEGER REFERENCES persons(id) ON DELETE SET NULL,
  marriage_date TEXT DEFAULT '', marriage_q TEXT DEFAULT 'exact', marriage_place TEXT DEFAULT '',
  divorce_date TEXT DEFAULT '', divorce_q TEXT DEFAULT 'exact', facts TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS family_children(
  family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  conf TEXT DEFAULT '', src INTEGER, PRIMARY KEY(family_id, person_id));
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  type TEXT DEFAULT '', date TEXT DEFAULT '', date_q TEXT DEFAULT 'exact', place TEXT DEFAULT '',
  descr TEXT DEFAULT '', conf TEXT DEFAULT '', src INTEGER);
CREATE TABLE IF NOT EXISTS attachments(
  id INTEGER PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  kind TEXT DEFAULT 'doc', caption TEXT DEFAULT '', orig_name TEXT DEFAULT '', stored TEXT NOT NULL,
  mime TEXT DEFAULT '', has_thumb INTEGER DEFAULT 0, created REAL);
"""

DATE_RE = re.compile(r"^(\d{4}(-\d{2}(-\d{2})?)?|--\d{2}-\d{2}|\d{4}(\|\d{4})+|\d{4}\.\.\d{4})?$")
# --MM-DD = day and month without year; 1882|1886 = one of these years; 1882..1886 = somewhere in between
PERSON_F = ["surname", "given", "patronymic", "maiden", "sex", "birth_date", "birth_q", "death_date", "death_q",
            "deceased", "birth_place", "death_place", "burial_place", "bio", "photo_id", "facts"]
FAMILY_F = ["p1", "p2", "marriage_date", "marriage_q", "marriage_place", "divorce_date", "divorce_q", "facts"]
EVENT_F = ["type", "date", "date_q", "place", "descr", "conf", "src", "src_note"]


def db():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    return c


def init():
    FILES.mkdir(parents=True, exist_ok=True)
    with db() as c:
        c.executescript(SCHEMA)
        # added later: a source written as text (book, archive, link) next to the optional file
        for table in ("events", "family_children"):
            if "src_note" not in [r[1] for r in c.execute(f"PRAGMA table_info({table})")]:
                c.execute(f"ALTER TABLE {table} ADD COLUMN src_note TEXT DEFAULT ''")
        # added later: where a file comes from, and what the document says
        have = [r[1] for r in c.execute("PRAGMA table_info(attachments)")]
        for col in ("source", "descr", "grp"):  # grp: pages of one document share it
            if col not in have:
                c.execute(f"ALTER TABLE attachments ADD COLUMN {col} TEXT DEFAULT ''")


# ---------- auth ----------
def _auth():
    return json.loads(AUTH.read_text()) if AUTH.exists() else None


def set_password(pw):
    DATA.mkdir(parents=True, exist_ok=True)
    salt = secrets.token_hex(16)
    h = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1).hex()
    old = _auth() or {}
    AUTH.write_text(json.dumps({"salt": salt, "hash": h, "secret": old.get("secret") or secrets.token_hex(32)}))
    os.chmod(AUTH, 0o600)


def _sign(ts, secret):
    return hmac.new(bytes.fromhex(secret), str(ts).encode(), "sha256").hexdigest()


def authed(req: Request):
    a = _auth()
    tok = req.cookies.get("rs", "")
    if not a or "." not in tok:
        return False
    ts, sig = tok.split(".", 1)
    return ts.isdigit() and time.time() - int(ts) < SESSION_DAYS * 86400 and hmac.compare_digest(sig, _sign(ts, a["secret"]))


# loopback = local; 192.168.x.x = home Wi-Fi; 100.64.0.0/10 and fd7a:115c:a1e0::/48 = tailnet devices.
# Behind `tailscale serve` uvicorn takes the real client address from X-Forwarded-For (sent by the proxy on
# 127.0.0.1), so tailnet visitors show up with their 100.x address, not as loopback.
ALLOWED_NETS = [ipaddress.ip_network(n) for n in
                ("127.0.0.0/8", "::1/128", "192.168.0.0/16", "100.64.0.0/10", "fd7a:115c:a1e0::/48")]


def _allowed_ip(host):
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return any(ip in n for n in ALLOWED_NETS if n.version == ip.version)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(req: Request, call_next):
    if not _allowed_ip(req.client.host if req.client else ""):
        return JSONResponse({"detail": "Доступ лише з домашньої мережі або Tailscale"}, status_code=403,
                            media_type="application/json; charset=utf-8")
    p = req.url.path
    if (p.startswith("/api/") or p.startswith("/files/")) and p not in ("/api/login", "/api/me") and not authed(req):
        return JSONResponse({"detail": "Потрібен вхід"}, status_code=401)
    return await call_next(req)


@app.get("/api/me")
def me(req: Request):
    return {"ok": authed(req), "configured": _auth() is not None}


@app.post("/api/login")
async def login(req: Request):
    a = _auth()
    pw = (await req.json()).get("password", "")
    if not a:
        raise HTTPException(503, "Пароль ще не встановлено (python3 app.py setpass)")
    h = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(a["salt"]), n=2 ** 14, r=8, p=1).hex()
    if not hmac.compare_digest(h, a["hash"]):
        time.sleep(1)
        raise HTTPException(401, "Невірний пароль")
    ts = int(time.time())
    r = JSONResponse({"ok": True})
    r.set_cookie("rs", f"{ts}.{_sign(ts, a['secret'])}", max_age=SESSION_DAYS * 86400, httponly=True,
                 samesite="strict", secure=req.url.scheme == "https" or req.headers.get("x-forwarded-proto") == "https")
    return r


@app.post("/api/logout")
def logout():
    r = JSONResponse({"ok": True})
    r.delete_cookie("rs")
    return r


# ---------- helpers ----------
def clean(body, allowed):
    out = {}
    for k in allowed:
        if k not in body:
            continue
        v = body[k]
        if k.endswith("_date") or k == "date":
            v = (v or "").strip()
            if not DATE_RE.match(v):
                raise HTTPException(400, f"Невірна дата: {v}")
        elif k.endswith("_q"):
            v = v if v in ("exact", "about") else "exact"
        elif k == "facts":
            v = json.dumps(v if isinstance(v, dict) else {}, ensure_ascii=False)
        elif k == "deceased":
            v = 1 if v else 0
        elif k in ("p1", "p2", "photo_id", "src"):
            v = int(v) if v not in (None, "") else None
        else:
            v = "" if v is None else str(v)[:20000]
        out[k] = v
    return out


def insert(c, table, row):
    keys = list(row)
    cur = c.execute(f"INSERT INTO {table}({','.join(keys)}) VALUES({','.join('?' * len(keys))})", [row[k] for k in keys])
    return cur.lastrowid


def update(c, table, id_, row):
    if row:
        c.execute(f"UPDATE {table} SET {','.join(k + '=?' for k in row)} WHERE id=?", [*row.values(), id_])


def person_fix(row):
    if row.get("death_date"):
        row["deceased"] = 1
    return row


def tree_of(c, table, id_):
    r = c.execute(f"SELECT tree_id FROM {table} WHERE id=?", (id_,)).fetchone()
    if not r:
        raise HTTPException(404, "Не знайдено")
    return r[0]


def check_same_tree(c, tree_id, *pids):
    for pid in pids:
        if pid is not None and tree_of(c, "persons", pid) != tree_id:
            raise HTTPException(400, "Людина з іншого дерева")


def load_tree(c, tid):
    t = c.execute("SELECT * FROM trees WHERE id=?", (tid,)).fetchone()
    if not t:
        raise HTTPException(404, "Дерево не знайдено")
    persons = [dict(r) for r in c.execute("SELECT * FROM persons WHERE tree_id=?", (tid,))]
    byid = {p["id"]: p for p in persons}
    for p in persons:
        p["facts"] = json.loads(p["facts"] or "{}")
        p["events"], p["files"] = [], []
    for e in c.execute("SELECT e.* FROM events e JOIN persons p ON p.id=e.person_id WHERE p.tree_id=? ORDER BY e.date, e.id", (tid,)):
        byid[e["person_id"]]["events"].append(dict(e))
    for a in c.execute("SELECT a.* FROM attachments a JOIN persons p ON p.id=a.person_id WHERE p.tree_id=? ORDER BY a.id", (tid,)):
        byid[a["person_id"]]["files"].append(dict(a))
    fams = [dict(r) for r in c.execute("SELECT * FROM families WHERE tree_id=?", (tid,))]
    fbyid = {f["id"]: f for f in fams}
    for f in fams:
        f["facts"] = json.loads(f["facts"] or "{}")
        f["children"] = []
    for fc in c.execute("SELECT fc.* FROM family_children fc JOIN families f ON f.id=fc.family_id WHERE f.tree_id=?", (tid,)):
        fbyid[fc["family_id"]]["children"].append(dict(fc))
    return dict(t), persons, fams


# ---------- trees ----------
@app.get("/api/trees")
def trees():
    with db() as c:
        return [dict(r) for r in c.execute(
            "SELECT t.*, (SELECT count(*) FROM persons p WHERE p.tree_id=t.id) AS count FROM trees t ORDER BY t.id")]


@app.post("/api/trees")
async def tree_create(req: Request):
    name = ((await req.json()).get("name") or "Нове дерево").strip()
    with db() as c:
        return {"id": insert(c, "trees", {"name": name, "created": time.time()})}


@app.patch("/api/trees/{tid}")
async def tree_patch(tid: int, req: Request):
    b = await req.json()
    with db() as c:
        if "root_id" in b and b["root_id"] is not None:
            check_same_tree(c, tid, int(b["root_id"]))
        row = {k: b[k] for k in ("name", "root_id") if k in b}
        update(c, "trees", tid, row)
    return {"ok": True}


@app.delete("/api/trees/{tid}")
def tree_delete(tid: int):
    with db() as c:
        stored = [r[0] for r in c.execute(
            "SELECT a.stored FROM attachments a JOIN persons p ON p.id=a.person_id WHERE p.tree_id=?", (tid,))]
        c.execute("DELETE FROM trees WHERE id=?", (tid,))
    for s in stored:
        _rm_file(s)
    return {"ok": True}


@app.get("/api/trees/{tid}/data")
def tree_data(tid: int):
    with db() as c:
        t, p, f = load_tree(c, tid)
    return {"tree": t, "persons": p, "families": f}


# ---------- persons ----------
@app.post("/api/trees/{tid}/persons")
async def person_create(tid: int, req: Request):
    row = person_fix(clean(await req.json(), PERSON_F))
    row["tree_id"] = tid
    with db() as c:
        if not c.execute("SELECT 1 FROM trees WHERE id=?", (tid,)).fetchone():
            raise HTTPException(404, "Дерево не знайдено")
        pid = insert(c, "persons", row)
        c.execute("UPDATE trees SET root_id=? WHERE id=? AND root_id IS NULL", (pid, tid))
    return {"id": pid}


@app.patch("/api/persons/{pid}")
async def person_patch(pid: int, req: Request):
    row = person_fix(clean(await req.json(), PERSON_F))
    with db() as c:
        tree_of(c, "persons", pid)
        if row.get("photo_id") and not c.execute("SELECT 1 FROM attachments WHERE id=? AND person_id=?",
                                                 (row["photo_id"], pid)).fetchone():
            raise HTTPException(400, "Фото не належить цій людині")
        update(c, "persons", pid, row)
    return {"ok": True}


@app.delete("/api/persons/{pid}")
def person_delete(pid: int):
    with db() as c:
        tid = tree_of(c, "persons", pid)
        stored = [r[0] for r in c.execute("SELECT stored FROM attachments WHERE person_id=?", (pid,))]
        c.execute("DELETE FROM persons WHERE id=?", (pid,))
        # drop families left without anyone meaningful
        c.execute("""DELETE FROM families WHERE tree_id=? AND (
            (p1 IS NULL AND p2 IS NULL) OR
            ((p1 IS NULL OR p2 IS NULL) AND NOT EXISTS(SELECT 1 FROM family_children fc WHERE fc.family_id=families.id)))""",
                  (tid,))
        c.execute("UPDATE trees SET root_id=(SELECT min(id) FROM persons WHERE tree_id=?) WHERE id=? AND root_id=?",
                  (tid, tid, pid))
    for s in stored:
        _rm_file(s)
    return {"ok": True}


# ---------- families ----------
@app.post("/api/trees/{tid}/families")
async def family_create(tid: int, req: Request):
    b = await req.json()
    row = clean(b, FAMILY_F)
    row["tree_id"] = tid
    with db() as c:
        check_same_tree(c, tid, row.get("p1"), row.get("p2"))
        fid = insert(c, "families", row)
        for ch in b.get("children", []):
            check_same_tree(c, tid, int(ch))
            c.execute("INSERT OR IGNORE INTO family_children(family_id, person_id) VALUES(?,?)", (fid, int(ch)))
    return {"id": fid}


@app.patch("/api/families/{fid}")
async def family_patch(fid: int, req: Request):
    row = clean(await req.json(), FAMILY_F)
    with db() as c:
        check_same_tree(c, tree_of(c, "families", fid), row.get("p1"), row.get("p2"))
        update(c, "families", fid, row)
    return {"ok": True}


@app.delete("/api/families/{fid}")
def family_delete(fid: int):
    with db() as c:
        c.execute("DELETE FROM families WHERE id=?", (fid,))
    return {"ok": True}


@app.put("/api/families/{fid}/children/{pid}")
async def child_put(fid: int, pid: int, req: Request):
    b = await req.json() if (await req.body()) else {}
    with db() as c:
        check_same_tree(c, tree_of(c, "families", fid), pid)
        src = int(b["src"]) if b.get("src") not in (None, "") else None
        c.execute("""INSERT INTO family_children(family_id, person_id, conf, src, src_note) VALUES(?,?,?,?,?)
                     ON CONFLICT(family_id, person_id) DO UPDATE SET conf=excluded.conf, src=excluded.src,
                     src_note=excluded.src_note""",
                  (fid, pid, b.get("conf", ""), src, str(b.get("src_note", ""))[:2000]))
    return {"ok": True}


@app.delete("/api/families/{fid}/children/{pid}")
def child_delete(fid: int, pid: int):
    with db() as c:
        c.execute("DELETE FROM family_children WHERE family_id=? AND person_id=?", (fid, pid))
        c.execute("""DELETE FROM families WHERE id=? AND (p1 IS NULL OR p2 IS NULL)
                     AND NOT EXISTS(SELECT 1 FROM family_children WHERE family_id=?)""", (fid, fid))
    return {"ok": True}


# ---------- events ----------
@app.post("/api/persons/{pid}/events")
async def event_create(pid: int, req: Request):
    row = clean(await req.json(), EVENT_F)
    row["person_id"] = pid
    with db() as c:
        tree_of(c, "persons", pid)
        return {"id": insert(c, "events", row)}


@app.patch("/api/events/{eid}")
async def event_patch(eid: int, req: Request):
    with db() as c:
        update(c, "events", eid, clean(await req.json(), EVENT_F))
    return {"ok": True}


@app.delete("/api/events/{eid}")
def event_delete(eid: int):
    with db() as c:
        c.execute("DELETE FROM events WHERE id=?", (eid,))
    return {"ok": True}


# ---------- files ----------
def _rm_file(stored):
    for p in (FILES / stored, FILES / (stored + ".t.jpg")):
        p.unlink(missing_ok=True)


def _thumb(path):
    try:
        from PIL import Image, ImageOps
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((320, 320))
            im.save(str(path) + ".t.jpg", "JPEG", quality=82)
        return 1
    except Exception:  # not an image or Pillow missing: original is used instead
        return 0


@app.post("/api/persons/{pid}/files")
async def file_upload(pid: int, file: UploadFile = File(...), caption: str = Form(""), kind: str = Form("doc"),
                      main: str = Form(""), source: str = Form(""), descr: str = Form(""), grp: str = Form("")):
    ext = Path(file.filename or "").suffix.lower()[:10]
    if not re.fullmatch(r"\.[a-z0-9]+|", ext):
        ext = ""
    stored = uuid.uuid4().hex + ext
    dest = FILES / stored
    size = 0
    with dest.open("wb") as out:
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > MAX_UPLOAD:
                out.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(413, "Файл завеликий (максимум 40 МБ)")
            out.write(chunk)
    thumb = _thumb(dest)
    with db() as c:
        try:
            tree_of(c, "persons", pid)
        except HTTPException:
            _rm_file(stored)
            raise
        aid = insert(c, "attachments", dict(person_id=pid, kind=kind if kind in ("doc", "photo") else "doc",
                                            caption=caption[:2000], source=source[:2000], descr=descr[:10000], grp=grp[:40], orig_name=(file.filename or "")[:300],
                                            stored=stored, mime=file.content_type or "", has_thumb=thumb,
                                            created=time.time()))
        if main:
            c.execute("UPDATE persons SET photo_id=? WHERE id=?", (aid, pid))
    return {"id": aid}


@app.patch("/api/files/{aid}")
async def file_patch(aid: int, req: Request):
    b = await req.json()
    row = {k: str(b[k]) for k in ("caption", "kind", "source", "descr", "grp") if k in b}
    with db() as c:
        update(c, "attachments", aid, row)
    return {"ok": True}


@app.delete("/api/files/{aid}")
def file_delete(aid: int):
    with db() as c:
        r = c.execute("SELECT stored FROM attachments WHERE id=?", (aid,)).fetchone()
        if not r:
            raise HTTPException(404, "Не знайдено")
        c.execute("UPDATE persons SET photo_id=NULL WHERE photo_id=?", (aid,))
        c.execute("UPDATE events SET src=NULL WHERE src=?", (aid,))
        c.execute("UPDATE family_children SET src=NULL WHERE src=?", (aid,))
        c.execute("DELETE FROM attachments WHERE id=?", (aid,))
    _rm_file(r[0])
    return {"ok": True}


@app.get("/files/{aid}")
# no-cache: deleting the newest file frees its id for the next upload, so a cached /files/<id> would show the old image
def file_get(aid: int, thumb: int = 0, dl: int = 0):
    with db() as c:
        r = c.execute("SELECT * FROM attachments WHERE id=?", (aid,)).fetchone()
    if not r:
        raise HTTPException(404)
    if thumb and r["has_thumb"]:
        return FileResponse(FILES / (r["stored"] + ".t.jpg"), media_type="image/jpeg",
                            headers={"Cache-Control": "private, no-cache"})
    return FileResponse(FILES / r["stored"], media_type=r["mime"] or None,
                        filename=r["orig_name"] or r["stored"],
                        content_disposition_type="attachment" if dl else "inline",
                        headers={"Cache-Control": "private, no-cache"})


# ---------- GEDCOM ----------
@app.get("/api/trees/{tid}/gedcom")
def gedcom_export(tid: int):
    with db() as c:
        t, p, f = load_tree(c, tid)
    body = gedcom.export(t, p, f)
    fn = re.sub(r"[^\w\- ]", "_", t["name"]) + ".ged"
    return Response(body.encode("utf-8"), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{_q(fn)}"})


def _q(s):
    from urllib.parse import quote
    return quote(s)


@app.post("/api/import/gedcom")
async def gedcom_import(file: UploadFile = File(...), name: str = Form("")):
    raw = await file.read()
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "Файл завеликий")
    for enc in ("utf-8-sig", "cp1251"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    records = gedcom.parse(text)
    persons, families = gedcom.to_rows(records)
    head = next((r for r in records if r["tag"] == "HEAD"), None)
    note = gedcom._val(head, "NOTE") if head else ""
    if not name.strip() and note.startswith("Дерево: "):
        name = note[len("Дерево: "):]
    if not persons:
        raise HTTPException(400, "У файлі не знайдено жодної людини")
    with db() as c:
        tid = insert(c, "trees", {"name": name.strip() or Path(file.filename or "Імпорт").stem, "created": time.time()})
        ids = {}
        famc = {}
        for xref, p in persons.items():
            evs = p.pop("events")
            famc[xref] = p.pop("famc")
            p["facts"] = json.dumps(p["facts"], ensure_ascii=False)
            p["tree_id"] = tid
            ids[xref] = insert(c, "persons", p)
            for e in evs:
                e["person_id"] = ids[xref]
                insert(c, "events", e)
        for f in families:
            kids, fx = f.pop("children"), f.pop("xref")
            f["p1"], f["p2"] = ids.get(f["p1"]), ids.get(f["p2"])
            f["facts"] = json.dumps(f["facts"], ensure_ascii=False)
            f["tree_id"] = tid
            fid = insert(c, "families", f)
            for k in kids:
                if k in ids:
                    link = famc[k].get(fx, {})
                    c.execute("INSERT OR IGNORE INTO family_children(family_id, person_id, conf, src_note) VALUES(?,?,?,?)",
                              (fid, ids[k], link.get("c", ""), link.get("note", "")))
        c.execute("UPDATE trees SET root_id=? WHERE id=?", (next(iter(ids.values())), tid))
    return {"id": tid, "persons": len(ids), "families": len(families)}


# ---------- backup ----------
@app.get("/api/backup")
def backup():
    tmp = tempfile.NamedTemporaryFile(suffix=".zip", delete=False)
    tmp.close()
    with zipfile.ZipFile(tmp.name, "w", zipfile.ZIP_DEFLATED) as z:
        snap = Path(tmp.name + ".db")
        with db() as src, sqlite3.connect(snap) as dst:
            src.backup(dst)
        z.write(snap, "rodovid.db")
        snap.unlink()
        for f in FILES.iterdir():
            z.write(f, f"files/{f.name}")
    from starlette.background import BackgroundTask
    return FileResponse(tmp.name, media_type="application/zip",
                        filename=f"rodovid-backup-{time.strftime('%Y-%m-%d')}.zip",
                        background=BackgroundTask(os.unlink, tmp.name))


@app.post("/api/restore")
async def restore(file: UploadFile = File(...)):
    raw = await file.read()
    try:
        z = zipfile.ZipFile(io.BytesIO(raw))
        names = z.namelist()
        if "rodovid.db" not in names:
            raise ValueError
    except Exception:
        raise HTTPException(400, "Це не резервна копія Родоводу")
    tmpdir = Path(tempfile.mkdtemp(dir=DATA))
    try:
        (tmpdir / "files").mkdir()
        for n in names:
            if n == "rodovid.db" or (n.startswith("files/") and re.fullmatch(r"files/[\w.\-]+", n)):
                (tmpdir / n).write_bytes(z.read(n))
        sqlite3.connect(tmpdir / "rodovid.db").execute("SELECT count(*) FROM persons").fetchone()
        # keep previous state next to the data, then swap in
        old = DATA / f"before-restore-{int(time.time())}"
        old.mkdir()
        shutil.move(str(DB), old / "rodovid.db")
        shutil.move(str(FILES), old / "files")
        shutil.move(str(tmpdir / "rodovid.db"), DB)
        shutil.move(str(tmpdir / "files"), FILES)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    init()  # an older backup may lack newer columns
    return {"ok": True}


app.mount("/", StaticFiles(directory=BASE / "static", html=True), name="static")
init()

if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "setpass":
        import getpass
        pw = sys.argv[2] if len(sys.argv) > 2 else getpass.getpass("Новий пароль: ")
        if len(pw) < 6:
            sys.exit("Пароль закороткий (мінімум 6 символів)")
        set_password(pw)
        print("Пароль встановлено")
    else:
        import uvicorn
        uvicorn.run(app, host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", 8820)))
