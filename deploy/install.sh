#!/bin/bash
# TabiLog デプロイ（要 sudo）: 配置・環境変数・systemd 常駐化までを一括実行する
set -e
cd "$(dirname "$0")"

id tabilog >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin tabilog
mkdir -p /opt/tabilog/web /var/lib/tabilog /etc/tabilog

install -m 755 ./tabilog-server /opt/tabilog/tabilog-server
cp ./web/index.html ./web/style.css ./web/app.js /opt/tabilog/web/
chmod -R a+rX /opt/tabilog/web

if [ ! -f /etc/tabilog/tabilog.env ]; then
  KEY=$(head -c 32 /dev/urandom | base64 | tr -d '\n')
  printf 'LISTEN_ADDR=127.0.0.1:18082\nDATABASE_PATH=/var/lib/tabilog/tabilog.db\nJWT_SIGNING_KEY=%s\nPUBLIC_BASE_URL=https://nserver.taila9210d.ts.net/tabilog\n' "$KEY" > /etc/tabilog/tabilog.env
  chmod 600 /etc/tabilog/tabilog.env
  echo "env を新規作成しました: /etc/tabilog/tabilog.env"
fi
chown -R tabilog:tabilog /var/lib/tabilog

install -m 644 ./tabilog.service /etc/systemd/system/tabilog.service
systemctl daemon-reload
systemctl enable tabilog.service
systemctl restart tabilog.service
sleep 1
echo "--- health ---"
curl -s http://127.0.0.1:18082/health && echo
curl -s http://127.0.0.1:18082/api/config && echo
systemctl --no-pager -l status tabilog.service | head -5
