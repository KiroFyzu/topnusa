#!/usr/bin/env bash
# Membuat paket deploy TANPA .env, database, dan kunci rahasia.
# Hasil: deploy-topnusa-YYYYMMDD-HHMM.zip — unggah file ini ke VPS.
#
# Pakai: ./scripts/pack-deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

rm -f deploy-topnusa-*.zip
OUT="deploy-topnusa-$(date +%Y%m%d-%H%M).zip"

zip -rq "$OUT" \
  server \
  src \
  public \
  scripts \
  index.html \
  app.js \
  package.json \
  package-lock.json \
  vite.config.js \
  .env.example \
  .gitignore \
  --exclude '*/node_modules/*' \
  --exclude '*/.git/*' \
  --exclude '*.db' \
  --exclude '*.db-wal' \
  --exclude '*.db-shm' \
  --exclude 'data/*' \
  --exclude '.env' \
  --exclude '.env.local' \
  --exclude '.env.*.local' \
  --exclude 'deploy-*.zip'

echo "Paket deploy: $OUT"
echo "Tidak disertakan: .env, data/ (database, upload, session secret), node_modules, dist"
echo
echo "Di VPS: unzip paket, salin .env.example menjadi .env lalu isi kuncinya,"
echo "kemudian: npm ci && npm run build && NODE_ENV=production npm start"
