#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    SUDO=""
    if [ "$(id -u)" -ne 0 ]; then
      if ! command -v sudo >/dev/null 2>&1; then
        printf '%s\n' 'Node.js و npm لازم‌اند؛ نصب آن‌ها به root نیاز دارد.' >&2
        exit 1
      fi
      SUDO="sudo"
    fi
    $SUDO apt-get update
    $SUDO apt-get install -y nodejs npm
  else
    printf '%s\n' 'Node.js 20 یا بالاتر و npm را نصب کنید و دوباره اجرا کنید.' >&2
    exit 1
  fi
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  printf 'نسخه فعلی Node.js: %s؛ نسخه 20 یا بالاتر لازم است.\n' "$(node --version)" >&2
  exit 1
fi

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
