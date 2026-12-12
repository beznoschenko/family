# Родовід

Особистий сайт для родинних дерев: кілька окремих дерев, картки людей з фото й документами, два вигляди (горизонтальне дерево та вертикальні картки), згортання гілок, експорт у PNG, PDF (друк), GEDCOM і повна резервна копія.

Сервер — Python (FastAPI) + SQLite, інтерфейс — чистий JavaScript без сторонніх бібліотек.

## Встановлення на телефон-сервер

```sh
sudo git clone https://github.com/beznoschenko/family /opt/rodovid
sudo sh /opt/rodovid/deploy/install.sh
```

Скрипт:
- створює користувача `rodovid`, дані в `/var/lib/rodovid`;
- ставить залежності у `/opt/rodovid/.venv`;
- просить пароль для входу на сайт;
- запускає службу `rodovid` на `127.0.0.1:8820`;
- створює окремий пристрій Tailscale «rodovid» (другий `tailscaled` у режимі userspace, TeachHub не зачіпає) і відкриває сайт тільки для ваших пристроїв: `https://rodovid.mink-procyon.ts.net/` (без Funnel, з інтернету недоступний). Під час першого запуску покаже посилання `login.tailscale.com/...` — увійдіть тим самим акаунтом;
- відкриває сайт і в домашній мережі: `http://192.168.3.56:8820` (інші адреси, крім домашньої мережі й Tailscale, сервер відхиляє);
- вмикає щоденний бекап (03:40, 7 останніх копій у `/var/backups/rodovid`) і щогодинне оновлення коду з GitHub.

Якщо репозиторій приватний, налаштуйте для `/opt/rodovid` ключ розгортання (deploy key), як для інших сервісів на телефоні.

**Бекап на Google Drive:** у `/etc/rodovid.env` вкажіть `RCLONE_REMOTE=gdrive:rodovid` (назва remote з вашого `rclone listremotes`) і, якщо треба, `RCLONE_CONFIG=/шлях/до/rclone.conf`.

**Змінити пароль:**
```sh
sudo su -s /bin/sh rodovid -c "RODOVID_DATA=/var/lib/rodovid /opt/rodovid/.venv/bin/python /opt/rodovid/app.py setpass"
```

Після встановлення в https://login.tailscale.com/admin/machines біля **rodovid** натисніть **⋯ → Disable key expiry**.

## Локальний запуск

```sh
pip install -r requirements.txt
python3 app.py setpass      # пароль
python3 app.py              # http://127.0.0.1:8820
python3 test_app.py         # самоперевірка сервера
node test_layout.js         # самоперевірка розкладки дерева
```
