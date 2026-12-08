"""GEDCOM 5.5.1 import/export for the rodovid schema."""
import re

MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
EVENT_TAGS = {"CHR": "Хрещення", "BAPM": "Хрещення", "MILI": "Військова служба", "RESI": "Проживання",
              "EMIG": "Еміграція", "IMMI": "Переселення", "OCCU": "Професія", "EDUC": "Освіта",
              "GRAD": "Випуск", "RETI": "Вихід на пенсію", "CENS": "Перепис", "NATU": "Громадянство"}


def date_to_ged(d, q):
    if not d:
        return ""
    if d.startswith("--"):  # no year: GEDCOM needs a date phrase in parentheses
        return f"({int(d[5:])} {MONTHS[int(d[2:4]) - 1]})"
    if ".." in d:
        a, b = d.split("..")
        return f"BET {a} AND {b}"
    if "|" in d:  # GEDCOM has no "one of": interpreted date with the list as a phrase
        ys = d.split("|")
        return f"INT {ys[0]} ({' або '.join(ys)})"
    parts = d.split("-")
    out = parts[0]
    if len(parts) >= 2:
        out = f"{MONTHS[int(parts[1]) - 1]} {out}"
    if len(parts) == 3:
        out = f"{int(parts[2])} {out}"
    return ("ABT " + out) if q == "about" else out


def ged_to_date(s):
    """Returns (iso_like, qualifier). Unparseable -> ('', '')."""
    s = re.sub(r"@#D[A-Z ]+@", "", (s or "").upper()).strip()
    m = re.fullmatch(r"\((\d{1,2}) ([A-Z]{3})\)", s)
    if m and m.group(2) in MONTHS:
        return f"--{MONTHS.index(m.group(2)) + 1:02d}-{int(m.group(1)):02d}", "exact"
    m = re.fullmatch(r"INT \d{4} \((\d{4}(?: (?:АБО|OR) \d{4})+)\)", s)
    if m:
        return "|".join(re.findall(r"\d{4}", m.group(1))), "exact"
    m = re.fullmatch(r"BET (\d{4}) AND (\d{4})", s)
    if m and int(m.group(1)) < int(m.group(2)):
        return f"{m.group(1)}..{m.group(2)}", "exact"
    about = False
    m = re.match(r"(ABT|ABOUT|EST|CAL|BEF|AFT|BET|FROM|TO|INT)\.?\s+(.*)", s)
    if m:
        about, s = True, m.group(2)
        s = re.split(r"\s(AND|TO)\s", s)[0]
    m = re.fullmatch(r"(?:(\d{1,2})\s+)?(?:([A-Z]{3})\s+)?(\d{3,4})(?:/\d+)?", s.strip())
    if not m:
        return "", ""
    day, mon, year = m.groups()
    if mon and mon not in MONTHS:
        return year.zfill(4), "about"
    out = year.zfill(4)
    if mon:
        out += f"-{MONTHS.index(mon) + 1:02d}"
        if day:
            out += f"-{int(day):02d}"
    return out, ("about" if about else "exact")


def _esc(v):
    return str(v).replace("\r", "").replace("@", "@@")


def _text(lines, level, tag, value):
    """Emit tag with multi-line value using CONT."""
    if value is None or value == "":
        return
    rows = _esc(value).split("\n")
    lines.append(f"{level} {tag} {rows[0]}")
    for r in rows[1:]:
        lines.append(f"{level + 1} CONT {r}")


def _conf(lines, level, fact):
    """Confidence (Rodovid extension _CONF: c=підтверджено, p=ймовірно, u=не підтверджено) and a text source (SOUR)."""
    fact = fact or {}
    if fact.get("c") in ("c", "p", "u"):
        lines.append(f"{level} _CONF {fact['c']}")
    _text(lines, level, "SOUR", fact.get("note") or "")


def _fact(node):
    """Read back what _conf wrote; None if there is nothing."""
    c = _val(node, "_CONF")
    note = next((x["value"].strip() for x in node["children"] if x["tag"] == "SOUR" and not x["value"].startswith("@")), "")
    return {k: v for k, v in (("c", c), ("note", note)) if v} or None


def export(tree, persons, families):
    L = ["0 HEAD", "1 SOUR RODOVID", "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8",
         f"1 NOTE Дерево: {_esc(tree['name'])}"]
    pid = {p["id"]: f"@I{p['id']}@" for p in persons}
    fams_of = {}
    famc_of = {}
    for f in families:
        for k in ("p1", "p2"):
            if f.get(k):
                fams_of.setdefault(f[k], []).append(f["id"])
        for c in f["children"]:
            famc_of.setdefault(c["person_id"], []).append((f["id"], {"c": c.get("conf"), "note": c.get("src_note", "")}))
    for p in persons:
        L.append(f"0 {pid[p['id']]} INDI")
        given = " ".join(x for x in (p["given"], p["patronymic"]) if x)
        L.append(f"1 NAME {_esc(given)} /{_esc(p['surname'] or '')}/")
        if p["given"]:
            L.append(f"2 GIVN {_esc(p['given'])}")
        if p["surname"]:
            L.append(f"2 SURN {_esc(p['surname'])}")
        if p["maiden"]:
            L.append(f"1 NAME {_esc(given)} /{_esc(p['maiden'])}/")
            L.append("2 TYPE birth")
            _conf(L, 2, p["facts"].get("maiden"))
        if p["sex"] in ("m", "f"):
            L.append(f"1 SEX {'M' if p['sex'] == 'm' else 'F'}")
        if p["birth_date"] or p["birth_place"]:
            L.append("1 BIRT")
            if p["birth_date"]:
                L.append(f"2 DATE {date_to_ged(p['birth_date'], p['birth_q'])}")
            _text(L, 2, "PLAC", p["birth_place"])
            _conf(L, 2, p["facts"].get("birth"))
        if p["deceased"] or p["death_date"] or p["death_place"]:
            L.append("1 DEAT" + ("" if (p["death_date"] or p["death_place"]) else " Y"))
            if p["death_date"]:
                L.append(f"2 DATE {date_to_ged(p['death_date'], p['death_q'])}")
            _text(L, 2, "PLAC", p["death_place"])
            _conf(L, 2, p["facts"].get("death"))
        if p["burial_place"]:
            L.append("1 BURI")
            _text(L, 2, "PLAC", p["burial_place"])
            _conf(L, 2, p["facts"].get("burial"))
        for e in p.get("events", []):
            L.append("1 EVEN" + (f" {_esc(e['descr'])}" if e["descr"] and "\n" not in e["descr"] else ""))
            _text(L, 2, "TYPE", e["type"] or "Подія")
            if e["date"]:
                L.append(f"2 DATE {date_to_ged(e['date'], e['date_q'])}")
            _text(L, 2, "PLAC", e["place"])
            if e["descr"] and "\n" in e["descr"]:
                _text(L, 2, "NOTE", e["descr"])
            _conf(L, 2, {"c": e["conf"], "note": e.get("src_note", "")})
        _text(L, 1, "NOTE", p["bio"])
        for fid, conf in famc_of.get(p["id"], []):
            L.append(f"1 FAMC @F{fid}@")
            _conf(L, 2, conf)
        for fid in fams_of.get(p["id"], []):
            L.append(f"1 FAMS @F{fid}@")
    sex = {p["id"]: p["sex"] for p in persons}
    for f in families:
        L.append(f"0 @F{f['id']}@ FAM")
        partners = [x for x in (f["p1"], f["p2"]) if x]
        # GEDCOM wants HUSB/WIFE; fall back to order when sex unknown
        husb = next((x for x in partners if sex.get(x) == "m"), None)
        wife = next((x for x in partners if x != husb and sex.get(x) != "m"), None)
        rest = [x for x in partners if x not in (husb, wife)]
        if not husb and rest:
            husb = rest.pop(0)
        if not wife and rest:
            wife = rest.pop(0)
        if husb:
            L.append(f"1 HUSB {pid[husb]}")
        if wife:
            L.append(f"1 WIFE {pid[wife]}")
        for c in f["children"]:
            L.append(f"1 CHIL {pid[c['person_id']]}")
        if f["marriage_date"] or f["marriage_place"]:
            L.append("1 MARR")
            if f["marriage_date"]:
                L.append(f"2 DATE {date_to_ged(f['marriage_date'], f['marriage_q'])}")
            _text(L, 2, "PLAC", f["marriage_place"])
            _conf(L, 2, f["facts"].get("marriage"))
        if f["divorce_date"]:
            L.append("1 DIV")
            L.append(f"2 DATE {date_to_ged(f['divorce_date'], f['divorce_q'])}")
    L.append("0 TRLR")
    return "\n".join(L) + "\n"


def parse(text):
    """Parse GEDCOM into nested records: list of dicts {tag, xref, value, children}."""
    text = text.lstrip("﻿")
    root = {"tag": "ROOT", "children": []}
    stack = [(-1, root)]
    for raw in text.splitlines():
        raw = raw.strip()
        if not raw:
            continue
        m = re.match(r"(\d+)\s+(@[^@]+@\s+)?(\S+)(?:\s(.*))?$", raw)
        if not m:
            continue
        lvl, xref, tag, val = int(m.group(1)), (m.group(2) or "").strip() or None, m.group(3).upper(), m.group(4) or ""
        while stack and stack[-1][0] >= lvl:
            stack.pop()
        parent = stack[-1][1]
        if tag in ("CONT", "CONC"):
            parent["value"] = parent.get("value", "") + ("\n" if tag == "CONT" else "") + val
            continue
        node = {"tag": tag, "xref": xref, "value": val.replace("@@", "@"), "children": []}
        parent["children"].append(node)
        stack.append((lvl, node))
    return root["children"]


def _sub(node, tag):
    return next((c for c in node["children"] if c["tag"] == tag), None)


def _val(node, tag):
    s = _sub(node, tag) if node else None
    return (s["value"] if s else "").strip()


def to_rows(records):
    """Convert parsed GEDCOM to plain person/family dicts keyed by xref."""
    persons, families = {}, []
    for r in records:
        if r["tag"] == "INDI":
            names = [c for c in r["children"] if c["tag"] == "NAME"]
            p = dict(surname="", given="", patronymic="", maiden="", sex="", birth_date="", birth_q="exact",
                     death_date="", death_q="exact", deceased=0, birth_place="", death_place="",
                     burial_place="", bio="", events=[], facts={}, famc={})
            for i, n in enumerate(names):
                m = re.match(r"([^/]*)(?:/([^/]*)/)?(.*)", n["value"])
                full = (m.group(1) or "").strip()
                givn = _val(n, "GIVN")
                sn = (_val(n, "SURN") or m.group(2) or "").strip()
                typ = _val(n, "TYPE").lower()
                if i == 0:
                    if givn and full.startswith(givn):
                        p["given"], p["patronymic"] = givn, full[len(givn):].strip()
                    else:
                        words = (givn or full).split()
                        p["given"] = words[0] if words else ""
                        p["patronymic"] = " ".join(words[1:])
                    p["surname"] = sn
                elif typ in ("birth", "maiden") and sn and sn != p["surname"]:
                    p["maiden"] = sn
                    if _fact(n):
                        p["facts"]["maiden"] = _fact(n)
                elif typ == "married" and sn:
                    p["maiden"], p["surname"] = p["surname"], sn
            sx = _val(r, "SEX").upper()
            p["sex"] = {"M": "m", "F": "f"}.get(sx, "")
            for tag, key in (("BIRT", "birth"), ("DEAT", "death")):
                ev = _sub(r, tag)
                if ev:
                    p[f"{key}_date"], q = ged_to_date(_val(ev, "DATE"))
                    p[f"{key}_q"] = q or "exact"
                    p[f"{key}_place"] = _val(ev, "PLAC")
                    if tag == "DEAT":
                        p["deceased"] = 1
                    if _fact(ev):
                        p["facts"][key] = _fact(ev)
                    raw = _val(ev, "DATE")
                    if raw and not p[f"{key}_date"]:
                        p["bio"] += f"{'Народження' if key == 'birth' else 'Смерть'}: {raw}\n"
            bu = _sub(r, "BURI")
            if bu:
                p["burial_place"] = _val(bu, "PLAC")
                if _fact(bu):
                    p["facts"]["burial"] = _fact(bu)
            notes = [c["value"] for c in r["children"] if c["tag"] == "NOTE" and not c["value"].startswith("@")]
            p["bio"] = (p["bio"] + "\n\n".join(notes)).strip()
            for c in r["children"]:
                if c["tag"] in EVENT_TAGS or c["tag"] == "EVEN":
                    d, q = ged_to_date(_val(c, "DATE"))
                    typ = _val(c, "TYPE") if c["tag"] == "EVEN" else EVENT_TAGS[c["tag"]]
                    descr = c["value"].strip()
                    if _val(c, "NOTE"):
                        descr = (descr + "\n" + _val(c, "NOTE")).strip()
                    p["events"].append(dict(type=typ or "Подія", date=d, date_q=q or "exact",
                                            place=_val(c, "PLAC"), descr=descr, conf=_val(c, "_CONF"),
                                            src_note=(_fact(c) or {}).get("note", "")))
                elif c["tag"] == "FAMC" and _fact(c):
                    p["famc"][c["value"].strip()] = _fact(c)
            if r["xref"]:
                persons[r["xref"]] = p
        elif r["tag"] == "FAM":
            f = dict(xref=r["xref"], facts={}, p1=_val(r, "HUSB") or None, p2=_val(r, "WIFE") or None,
                     children=[c["value"].strip() for c in r["children"] if c["tag"] == "CHIL"],
                     marriage_date="", marriage_q="exact", marriage_place="", divorce_date="", divorce_q="exact")
            if not f["p1"]:
                f["p1"], f["p2"] = f["p2"], None
            ma = _sub(r, "MARR")
            if ma:
                f["marriage_date"], q = ged_to_date(_val(ma, "DATE"))
                f["marriage_q"] = q or "exact"
                f["marriage_place"] = _val(ma, "PLAC")
                if _fact(ma):
                    f["facts"]["marriage"] = _fact(ma)
            dv = _sub(r, "DIV")
            if dv:
                f["divorce_date"], q = ged_to_date(_val(dv, "DATE"))
                f["divorce_q"] = q or "exact"
            families.append(f)
    return persons, families
