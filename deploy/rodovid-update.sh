#!/bin/sh
# Pull new code from GitHub; restart only when something changed.
set -eu
cd /opt/rodovid
OLD=$(git rev-parse HEAD)
git pull -q --ff-only
NEW=$(git rev-parse HEAD)
[ "$OLD" = "$NEW" ] && exit 0
if git diff --name-only "$OLD" "$NEW" | grep -q '^requirements.txt$'; then
  .venv/bin/pip install -q -r requirements.txt
fi
systemctl restart rodovid
echo "updated $OLD -> $NEW"
