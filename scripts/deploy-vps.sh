#!/usr/bin/env bash
# Kirim kode ke VPS lewat rsync, TANPA membawa .env dan database.
# File .env dan data/ yang sudah ada di VPS tidak disentuh (dikecualikan).
#
# Pakai: ./scripts/deploy-vps.sh user@ip-vps:/var/www/topnusa
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${1:?Pakai: ./scripts/deploy-vps.sh user@ip-vps:/path/tujuan}"

rsync -az --delete \
  --include '.env.example' \
  --exclude '.env' \
  --exclude '.env.*' \
  --exclude 'data/' \
  --exclude '*.db' \
  --exclude '*.db-wal' \
  --exclude '*.db-shm' \
  --exclude '*.db-journal' \
  --exclude 'node_modules/' \
  --exclude '.git/' \
  --exclude '.logs/' \
  --exclude 'files/' \
  --exclude 'downloads/' \
  --exclude 'deploy-*.zip' \
  ./ "$TARGET/"

echo "Selesai. Kode terkirim ke $TARGET (tanpa .env & database)."
echo "Di VPS: npm ci && npm run build lalu restart service."
