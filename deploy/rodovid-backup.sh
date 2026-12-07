#!/bin/sh
# Daily backup: consistent DB snapshot + files -> /var/backups/rodovid, then optional rclone upload.
set -eu
[ -f /etc/rodovid.env ] && . /etc/rodovid.env
DATA=/var/lib/rodovid
OUT=/var/backups/rodovid
mkdir -p "$OUT"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
/opt/rodovid/.venv/bin/python -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close()" \
  "$DATA/rodovid.db" "$TMP/rodovid.db"
cp -a "$DATA/files" "$TMP/files"
NAME="rodovid-$(date +%F).tar.gz"
tar czf "$OUT/$NAME" -C "$TMP" rodovid.db files
ls -1t "$OUT"/rodovid-*.tar.gz | tail -n +8 | xargs -r rm -f   # keep 7 days locally
if [ -n "${RCLONE_REMOTE:-}" ]; then
  rclone ${RCLONE_CONFIG:+--config "$RCLONE_CONFIG"} copy "$OUT/$NAME" "$RCLONE_REMOTE"
fi
echo "backup ok: $NAME"
