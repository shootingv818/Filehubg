#!/usr/bin/env bash
set -euo pipefail

# FileHub — نصب و راه‌اندازی یک‌جا روی سرور ایران
# خروجی: لینک سایت + کلید پنل

DOMAIN="${1:-${DOMAIN:-}}"
PANEL_KEY="${PANEL_KEY:-$(openssl rand -hex 16 2>/dev/null || head -c32 /dev/urandom | tr -dc 'a-f0-9')}"
APP_DIR="/var/www/filehub"
PORT="3000"

echo "==> به‌روزرسانی سیستم و نصب پیش‌نیازها..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" git curl nginx openssl ca-certificates

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 18 ]; then
  echo "==> نصب Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

if ! command -v pm2 >/dev/null 2>&1; then
  echo "==> نصب PM2..."
  npm install -g pm2 --no-audit --no-fund
fi

if [ -d "$APP_DIR/.git" ]; then
  echo "==> به‌روزرسانی سورس از گیت‌هاب..."
  cd "$APP_DIR"
  git pull
else
  echo "==> دریافت سورس از گیت‌هاب..."
  mkdir -p /var/www
  git clone https://github.com/shootingv818/Filehubg.git "$APP_DIR"
  cd "$APP_DIR"
fi

echo "==> نصب کتابخانه‌ها..."
npm install --no-audit --no-fund

if [ -z "$DOMAIN" ]; then
  DOMAIN="$(hostname -I 2>/dev/null | awk '{print $1}')"
fi
[ -n "$DOMAIN" ] || DOMAIN="_"

echo "==> تنظیم Nginx روی $DOMAIN..."
cat > /etc/nginx/sites-available/filehub <<EOF
server {
    listen 80;
    server_name ${DOMAIN};
    client_max_body_size 500m;

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 300s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/filehub /etc/nginx/sites-enabled/filehub
rm -f /etc/nginx/sites-enabled/default
nginx -t

echo "==> آزادسازی پورت 80 در صورت اشغال..."
if ss -lptn 2>/dev/null | grep -q ':80 '; then
  PID="$(ss -lptn 2>/dev/null | grep ':80 ' | head -n1 | grep -oP 'pid=\K[0-9]+' || true)"
  if [ -n "$PID" ] && [ "$PID" != "$$" ]; then
    echo "پورت 80 توسط PID $PID اشغال شده و متوقف می‌شود..."
    kill "$PID" 2>/dev/null || true
    sleep 1
  fi
fi

systemctl enable nginx >/dev/null 2>&1 || true
systemctl restart nginx || systemctl start nginx || true

echo "==> اجرای همیشه‌روشن با PM2..."
pm2 delete filehub >/dev/null 2>&1 || true
PANEL_KEY="$PANEL_KEY" HOST="127.0.0.1" PORT="$PORT" TRUST_PROXY="1" pm2 start server.js --name filehub
pm2 save
pm2 startup systemd -u "$(whoami)" --hp "$HOME" >/dev/null 2>&1 || true

echo ""
echo "=============================================="
echo "سایت:  http://${DOMAIN}/"
echo "کلید پنل:  ${PANEL_KEY}"
echo "=============================================="
