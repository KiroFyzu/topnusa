#!/usr/bin/env bash
# Pasang TopNusa Market di VPS Ubuntu yang masih kosong — satu perintah.
#
# Pakai (sebagai root di VPS):
#   bash pasang-topnusa.sh /tmp/deploy-topnusa-XXXXXXXX-XXXX.zip topnusa.biz.id
#
# Tanpa argumen domain, aplikasi tetap terpasang dan jalan di port 3001,
# Nginx melayani lewat IP VPS (bisa ditambah domain + HTTPS kapan saja).
#
# Yang dikerjakan: paket dasar, swap (kalau RAM kecil), Node.js 24, user
# aplikasi, unzip kode, .env otomatis, npm ci + build, layanan systemd,
# Nginx, firewall, cron backup, dan uji kesehatan.
set -euo pipefail

ZIP="${1:-}"
DOMAIN="${2:-}"
APP_DIR=/var/www/topnusa
APP_USER=topnusa

if [[ $EUID -ne 0 ]]; then
  echo "Jalankan sebagai root: sudo bash $0 $*" >&2
  exit 1
fi
if [[ -z "$ZIP" || ! -f "$ZIP" ]]; then
  echo "Pakai: bash $0 /path/deploy-topnusa-XXXX.zip [domain.com]" >&2
  echo "File zip belum ada di VPS. Unggah dulu lewat panel vpsmurah (File Manager)" >&2
  echo "atau dari komputermu: scp deploy-topnusa-*.zip root@IP_VPS:/tmp/" >&2
  exit 1
fi
if [[ -z "$DOMAIN" ]]; then
  read -r -p "Domain toko (kosongkan untuk pakai IP saja): " DOMAIN || true
fi
DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m    %s\033[0m\n' "$*"; }

step "1/9 Paket dasar"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl unzip ca-certificates nginx ufw >/dev/null
ok "curl, unzip, nginx, ufw siap"

step "2/9 Swap (bila RAM di bawah 2 GB)"
MEM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if (( MEM_MB < 1900 )) && [[ ! -f /swapfile ]]; then
  fallocate -l 1G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  ok "swap 1 GB ditambahkan (RAM terdeteksi ${MEM_MB} MB)"
else
  ok "tidak perlu swap (RAM ${MEM_MB} MB)"
fi

step "3/9 Node.js 24 LTS"
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -v | sed 's/^v\([0-9]*\).*/\1/')
fi
if (( NODE_MAJOR < 22 )); then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
ok "node $(node -v), npm $(npm -v)"

step "4/9 User aplikasi"
id -u "$APP_USER" >/dev/null 2>&1 || adduser --system --group --home "$APP_DIR" "$APP_USER" >/dev/null
mkdir -p "$APP_DIR"

step "5/9 Menyalin kode"
unzip -oq "$ZIP" -d "$APP_DIR"
ok "kode ada di $APP_DIR (file .env dan data/ lama tidak disentuh)"

step "6/9 Konfigurasi .env"
cd "$APP_DIR"
if [[ -f .env ]]; then
  ok ".env sudah ada, dibiarkan apa adanya"
else
  cp .env.example .env
  sed -i \
    -e 's/^NODE_ENV=.*/NODE_ENV=production/' \
    -e 's/^PORT=.*/PORT=3001/' \
    -e 's/^HOST=.*/HOST=127.0.0.1/' \
    .env
  if [[ -n "$DOMAIN" ]]; then
    sed -i "s|^APP_URL=.*|APP_URL=https://$DOMAIN|" .env
    sed -i "s|^GOOGLE_CALLBACK_URL=.*|GOOGLE_CALLBACK_URL=https://$DOMAIN/api/auth/google/callback|" .env
  fi
  chmod 600 .env
  ok ".env dibuat (API key Resend/KiPay bisa diisi nanti dari menu Pengaturan admin)"
fi

step "7/9 Dependensi dan build"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
sudo -u "$APP_USER" npm ci --no-audit --no-fund
sudo -u "$APP_USER" npm run build
sudo -u "$APP_USER" mkdir -p data/uploads data/backup
chmod 700 data
chown -R "$APP_USER:$APP_USER" data
ok "folder dist/ dan data/ siap"

step "8/9 Layanan systemd + Nginx"
cat > /etc/systemd/system/topnusa.service <<'UNIT'
[Unit]
Description=TopNusa Market
After=network.target

[Service]
Type=simple
User=topnusa
Group=topnusa
WorkingDirectory=/var/www/topnusa
Environment=NODE_ENV=production
EnvironmentFile=/var/www/topnusa/.env
ExecStart=/usr/bin/node --env-file-if-exists=.env app.js
Restart=always
RestartSec=3
StandardOutput=append:/var/log/topnusa.log
StandardError=append:/var/log/topnusa.log
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
touch /var/log/topnusa.log
chown "$APP_USER:$APP_USER" /var/log/topnusa.log
systemctl daemon-reload
systemctl enable --now topnusa >/dev/null 2>&1
systemctl restart topnusa
ok "layanan topnusa aktif"

SERVER_NAME="${DOMAIN:-_}"
cat > /etc/nginx/sites-available/topnusa <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name $SERVER_NAME;

    client_max_body_size 25m;

    location /assets/ {
        proxy_pass http://127.0.0.1:3001;
        expires 30d;
        add_header Cache-Control "public";
    }

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
NGINX
ln -sf /etc/nginx/sites-available/topnusa /etc/nginx/sites-enabled/topnusa
rm -f /etc/nginx/sites-enabled/default
nginx -t >/dev/null
systemctl reload nginx
ok "Nginx melayani $SERVER_NAME"

ufw allow OpenSSH >/dev/null 2>&1 || true
ufw allow 'Nginx Full' >/dev/null 2>&1 || true
ufw --force enable >/dev/null 2>&1 || true

cat > /usr/local/bin/topnusa-backup.sh <<'BK'
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date +%F-%H%M)
DEST=/var/backups/topnusa
mkdir -p "$DEST"
tar -czf "$DEST/data-$STAMP.tar.gz" -C /var/www/topnusa data
find "$DEST" -name 'data-*.tar.gz' -mtime +14 -delete
BK
chmod +x /usr/local/bin/topnusa-backup.sh
(crontab -l 2>/dev/null | grep -v 'topnusa-backup.sh' || true; echo "0 2 * * * /usr/local/bin/topnusa-backup.sh") | crontab -
ok "backup harian jam 02.00 ke /var/backups/topnusa"

step "9/9 Uji kesehatan"
CODE=000
for _ in $(seq 1 30); do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/config || true)
  [[ "$CODE" == "200" ]] && break
  sleep 1
done
if [[ "$CODE" != "200" ]]; then
  echo "Aplikasi belum menjawab (HTTP $CODE). Lihat log: tail -50 /var/log/topnusa.log" >&2
  exit 1
fi
ok "API menjawab 200 di 127.0.0.1:3001"

if [[ -n "$DOMAIN" ]] && command -v certbot >/dev/null 2>&1; then
  if [[ "$(getent hosts "$DOMAIN" | awk '{print $1}' | head -1)" == "$(curl -s -4 ifconfig.me || true)" ]]; then
    certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect || \
      echo "HTTPS belum aktif. Jalankan manual: certbot --nginx -d $DOMAIN"
  else
    echo "DNS $DOMAIN belum mengarah ke IP VPS ini — HTTPS dilewati."
    echo "Setelah DNS benar: apt install -y certbot python3-certbot-nginx && certbot --nginx -d $DOMAIN"
  fi
else
  echo "Untuk HTTPS nanti: apt install -y certbot python3-certbot-nginx && certbot --nginx -d $DOMAIN"
fi

cat <<INFO

Terpasang. Ringkasan:
  Folder aplikasi : $APP_DIR
  Alamat          : http://${DOMAIN:-IP_VPS}
  Layanan         : systemctl status topnusa   (log: tail -f /var/log/topnusa.log)
  Login admin     : username admin / password AdminTopNusa2026
                    (otomatis dihapus setelah topnusast@gmail.com masuk lewat OTP)
  Update nanti    : unggah zip baru, lalu
                    cd $APP_DIR && unzip -o /tmp/deploy-topnusa-*.zip \\
                    && sudo -u $APP_USER npm ci && sudo -u $APP_USER npm run build \\
                    && systemctl restart topnusa
INFO
