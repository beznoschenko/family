"""Self-check: python3 -m pytest -q test_app.py  (or just: python3 test_app.py)"""
import io
import os
import tempfile
import zipfile

os.environ["RODOVID_DATA"] = tempfile.mkdtemp()
from fastapi.testclient import TestClient  # noqa: E402

import app as A  # noqa: E402
import gedcom  # noqa: E402

A.set_password("secret123")
c = TestClient(A.app, client=("127.0.0.1", 5000))


def test_all():
    assert c.get("/api/trees").status_code == 401
    assert TestClient(A.app, client=("8.8.8.8", 1)).get("/api/me").status_code == 403
    assert TestClient(A.app, client=("192.168.3.20", 1)).get("/api/me").status_code == 200
    assert TestClient(A.app, client=("100.101.102.103", 1)).get("/api/me").status_code == 200   # tailnet via serve
    assert c.post("/api/login", json={"password": "bad"}).status_code == 401
    assert c.post("/api/login", json={"password": "secret123"}).status_code == 200
    tid = c.post("/api/trees", json={"name": "Моє"}).json()["id"]
    p = lambda **kw: c.post(f"/api/trees/{tid}/persons", json=kw).json()["id"]
    me = p(surname="Петрова", given="Валентина", patronymic="Анатоліївна", maiden="Безнощенко", sex="f",
           birth_date="1997-02-12", birth_place="Світловодськ", facts={"birth": {"c": "c"}})
    dad = p(surname="Безнощенко", given="Анатолій", sex="m", birth_date="1957-12-06")
    mom = p(surname="Безнощенко", given="Ірина", sex="f", birth_date="1960-10-20")
    sava = p(surname="Безнощенко", given="Сава", sex="m", birth_date="1900", birth_q="about", death_date="1943")
    assert c.get(f"/api/trees").json()[0]["root_id"] == me
    f = c.post(f"/api/trees/{tid}/families", json={"p1": dad, "p2": mom, "children": [me],
                                                    "marriage_date": "1990"}).json()["id"]
    c.put(f"/api/families/{f}/children/{me}", json={"conf": "c", "src_note": "Свідоцтво про народження"})
    c.patch(f"/api/persons/{dad}", json={"facts": {"birth": {"c": "p", "note": "Метрична книга 1957, арк. 12"}}})
    assert c.post(f"/api/trees/{tid}/persons", json={"birth_date": "12.02.1997"}).status_code == 400
    c.post(f"/api/persons/{me}/events", json={"type": "Хрещення", "date": "1997-03"})
    up = c.post(f"/api/persons/{me}/files", files={"file": ("a.txt", b"hello", "text/plain")},
                data={"caption": "Свідоцтво", "kind": "doc", "source": "ЦДІАК ф.127", "descr": "Батьки: Яків і Ксенія"})
    aid = up.json()["id"]
    c.patch(f"/api/files/{aid}", json={"descr": "Батьки: Яків Павлович і Ксенія Марківна", "grp": "g1"})
    c.post(f"/api/persons/{me}/files", files={"file": ("b.txt", b"page2", "text/plain")}, data={"caption": "Свідоцтво", "grp": "g1"})
    fl = next(x for x in c.get(f"/api/trees/{tid}/data").json()["persons"] if x["id"] == me)["files"][0]
    assert fl["source"] == "ЦДІАК ф.127" and fl["descr"].startswith("Батьки: Яків Павлович")
    fls = next(x for x in c.get(f"/api/trees/{tid}/data").json()["persons"] if x["id"] == me)["files"]
    assert [x["grp"] for x in fls] == ["g1", "g1"]  # two pages of one document
    assert c.get(f"/files/{aid}").content == b"hello"
    d = c.get(f"/api/trees/{tid}/data").json()
    sv = next(x for x in d["persons"] if x["id"] == sava)
    assert sv["deceased"] == 1  # auto from death date
    assert d["families"][0]["children"][0]["conf"] == "c"

    ged = c.get(f"/api/trees/{tid}/gedcom").text
    assert "1 NAME Валентина Анатоліївна /Петрова/" in ged and "2 TYPE birth" in ged and "ABT 1900" in ged
    r = c.post("/api/import/gedcom", files={"file": ("x.ged", ged.encode(), "text/plain")}, data={"name": ""}).json()
    assert r["persons"] == 4 and r["families"] == 1
    assert c.get("/api/trees").json()[-1]["name"] == "Моє"  # name restored from the file
    d2 = c.get(f"/api/trees/{r['id']}/data").json()
    v = next(x for x in d2["persons"] if x["given"] == "Валентина")
    assert (v["patronymic"], v["maiden"], v["birth_date"]) == ("Анатоліївна", "Безнощенко", "1997-02-12")
    assert v["events"][0]["type"] == "Хрещення"
    assert v["facts"]["birth"]["c"] == "c"
    assert d2["families"][0]["children"][0]["conf"] == "c"
    assert d2["families"][0]["children"][0]["src_note"] == "Свідоцтво про народження"
    dd = next(x for x in d2["persons"] if x["given"] == "Анатолій")
    assert dd["facts"]["birth"] == {"c": "p", "note": "Метрична книга 1957, арк. 12"}
    assert gedcom.ged_to_date("ABT 1900") == ("1900", "about")
    assert gedcom.date_to_ged("--11-26", "exact") == "(26 NOV)" and gedcom.ged_to_date("(26 NOV)") == ("--11-26", "exact")
    assert c.post(f"/api/trees/{tid}/persons", json={"given": "X", "birth_date": "--11-26"}).status_code == 200
    assert gedcom.ged_to_date("5 JUN 1930") == ("1930-06-05", "exact")
    assert gedcom.ged_to_date("BET 1880 AND 1886") == ("1880..1886", "exact")
    for d in ("1882|1886", "1882..1886"):
        assert gedcom.ged_to_date(gedcom.date_to_ged(d, "exact")) == (d, "exact")
    assert c.post(f"/api/trees/{tid}/persons", json={"given": "Y", "birth_date": "1882|1886"}).status_code == 200

    bk = c.get("/api/backup").content
    assert "rodovid.db" in zipfile.ZipFile(io.BytesIO(bk)).namelist()
    c.delete(f"/api/trees/{tid}")
    assert len(c.get("/api/trees").json()) == 1
    assert c.post("/api/restore", files={"file": ("b.zip", bk, "application/zip")}).status_code == 200
    assert len(c.get("/api/trees").json()) == 2
    assert c.get(f"/files/{aid}").content == b"hello"

    c.delete(f"/api/persons/{dad}")
    fams = c.get(f"/api/trees/{tid}/data").json()["families"]
    assert fams[0]["p1"] is None and fams[0]["p2"] == mom  # family kept: mother + child remain


if __name__ == "__main__":
    test_all()
    print("OK")
