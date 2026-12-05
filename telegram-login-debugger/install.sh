#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "$0")"

NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
fi

if [ "$NODE_MAJOR" -lt 20 ] || ! command -v npm >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    SUDO=""
    if [ "$(id -u)" -ne 0 ]; then
      if ! command -v sudo >/dev/null 2>&1; then
        printf '%s\n' 'ارتقای Node.js به root یا sudo نیاز دارد.' >&2
        exit 1
      fi
      SUDO="sudo"
    fi
    if [ "$NODE_MAJOR" -gt 0 ]; then
      printf 'ارتقای Node.js %s به Node.js 22 LTS…\n' "$(node --version)"
    fi
    export DEBIAN_FRONTEND=noninteractive
    $SUDO apt-get update
    $SUDO apt-get install -y ca-certificates curl
    # مخزن رسمی NodeSource؛ جایگزین Node قدیمی apt می‌شود، نه یک بسته کنار آن.
    # SUDO خالی در حالت root نباید قبل از -E قرار گیرد؛ -E فقط آرگومان sudo است.
    if [ "$(id -u)" -eq 0 ]; then
      curl -fsSL https://deb.nodesource.com/setup_22.x | env DEBIAN_FRONTEND=noninteractive bash -
    else
      curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    fi
    $SUDO apt-get install -y --allow-downgrades nodejs
    hash -r
  else
    printf '%s\n' 'Node.js 20 یا بالاتر و npm را نصب کنید و دوباره اجرا کنید.' >&2
    exit 1
  fi
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$NODE_MAJOR" -lt 20 ] || ! command -v npm >/dev/null 2>&1; then
  printf 'Node.js 20+ یا npm در دسترس نیست؛ نسخه فعلی: %s\n' "$(node --version)" >&2
  exit 1
fi
printf 'استفاده از Node.js %s و npm %s\n' "$(node --version)" "$(npm --version)"

if [ ! -f .env ]; then
  cp .env.example .env
  printf '%s\n' 'فایل .env ساخته شد؛ TELEGRAM_API_ID و TELEGRAM_API_HASH را وارد کنید.'
fi

if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund --ignore-scripts
else
  npm install --no-audit --no-fund --ignore-scripts
fi

npm test
npm run check

printf '\nنصب و تست‌ها موفق بودند.\n'
printf '%s\n' 'اجرای ابزار: npm start'
