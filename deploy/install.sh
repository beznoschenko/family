#!/bin/sh
# Run as root on the phone after cloning the repo to /opt/rodovid:  sh /opt/rodovid/deploy/install.sh
set -eu
APP=/opt/rodovid
DATA=/var/lib/rodovid
HTTPS_PORT=8444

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

if [ ! -f "$DATA/auth.json" ]; then
  echo "Встановіть пароль для входу на сайт:"
  su -s /bin/sh rodovid -c "RODOVID_DATA=$DATA $APP/.venv/bin/python $APP/app.py setpass"
fi

systemctl enable --now rodovid.service rodovid-backup.timer rodovid-update.timer
sleep 2
curl -fsS http://127.0.0.1:8810/api/me >/dev/null && echo "Сайт працює на 127.0.0.1:8810"

# tailnet only (no Funnel): reachable just from your own devices
tailscale serve --bg --https=$HTTPS_PORT http://127.0.0.1:8810
echo "Готово. Адреса: https://$(tailscale status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'):$HTTPS_PORT"
