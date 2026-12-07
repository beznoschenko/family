#!/bin/sh
# Run as root on the phone after cloning the repo to /opt/rodovid:  sh /opt/rodovid/deploy/install.sh
set -eu
APP=/opt/rodovid
DATA=/var/lib/rodovid

[ "$(id -u)" = 0 ] || { echo "Запустіть через sudo"; exit 1; }
[ -f "$APP/app.py" ] || { echo "Спершу склонуйте репозиторій у $APP"; exit 1; }

if ! id rodovid >/dev/null 2>&1; then
  if command -v useradd >/dev/null; then useradd --system --home-dir "$DATA" --shell /sbin/nologin rodovid
  else addgroup -S rodovid && adduser -S -D -H -h "$DATA" -s /sbin/nologin -G rodovid rodovid; fi
fi
mkdir -p "$DATA/files"
chown -R rodovid:rodovid "$DATA"
chmod 700 "$DATA"

# Pillow from Alpine packages avoids compiling it on the phone
command -v apk >/dev/null && apk add -q py3-pillow py3-virtualenv 2>/dev/null || true
[ -d "$APP/.venv" ] || python3 -m venv --system-site-packages "$APP/.venv"
"$APP/.venv/bin/pip" install -q -r "$APP/requirements.txt"

cp "$APP"/deploy/*.service "$APP"/deploy/*.timer /etc/systemd/system/
[ -f /etc/rodovid.env ] || printf '# Куди копіювати щоденний бекап (порожньо = тільки на телефоні)\nRCLONE_REMOTE=\n# Шлях до rclone.conf, якщо він не в /root/.config/rclone/\nRCLONE_CONFIG=\n' > /etc/rodovid.env
systemctl daemon-reload

# firewall: persistent file for reboots + live rule now (only if missing, so re-runs don't duplicate it)
if command -v nft >/dev/null; then
  mkdir -p /etc/nftables.d && cp "$APP/deploy/rodovid.nft" /etc/nftables.d/60_rodovid.nft
  nft list chain inet filter input 2>/dev/null | grep -q '"rodovid (LAN)"' || \
    nft add rule inet filter input ip saddr 192.168.0.0/16 tcp dport 8820 accept comment '"rodovid (LAN)"'
fi

if [ ! -f "$DATA/auth.json" ]; then
  echo "Встановіть пароль для входу на сайт:"
  su -s /bin/sh rodovid -c "RODOVID_DATA=$DATA $APP/.venv/bin/python $APP/app.py setpass"
fi

systemctl enable --now rodovid-backup.timer rodovid-update.timer
systemctl enable rodovid.service
systemctl restart rodovid.service   # restart, so a re-run picks up the new port/settings
# the old phone needs a while to import FastAPI: wait up to 60 s
python3 - <<'PY' || { echo "Сайт не відповідає. Журнал:"; journalctl -u rodovid -n 30 --no-pager; }
import time, urllib.request
for _ in range(60):
    try:
        urllib.request.urlopen("http://127.0.0.1:8820/api/me"); print("Сайт працює на 127.0.0.1:8820"); break
    except OSError:
        time.sleep(1)
else:
    raise SystemExit(1)
PY

# Own Tailscale device "rodovid" (separate from TeachHub); serve only, no Funnel: reachable just from your devices
systemctl enable --now tailscaled-rodovid.service
TS="tailscale --socket=/run/tailscale-rodovid/tailscaled.sock"
for i in 1 2 3 4 5 6 7 8 9 10; do [ -S /run/tailscale-rodovid/tailscaled.sock ] && break; sleep 1; done
if ! $TS status >/dev/null 2>&1; then
  echo "Відкрийте посилання нижче й увійдіть тим самим акаунтом Tailscale, що й на телефоні:"
  $TS up --hostname=rodovid
fi
$TS serve --bg --https=443 http://127.0.0.1:8820
echo "Готово. Адреса: https://$($TS status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')/"
