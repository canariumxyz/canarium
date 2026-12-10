#!/usr/bin/env bash
# CANARIUM -> VPS (canarium.xyz). Pattern of PERMAFROST's deploy-vps.sh. NOT RUN by the build: the owner runs it at launch.
# Two services: canarium-fork (read-only mainnet proxy :8691 + anvil fork :8690 with hardfork osaka, journal replay) and
# canarium (site :5460). Admin secrets go to /etc/canarium.env (root-only), copied from the local .env.
#   VPS=root@<host> ./deploy-vps.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"
: "${VPS:?set VPS=root@<host> (refusing to guess a server)}"
DOMAIN="canarium.xyz"
PORT=5460
APP=/opt/canarium
SSHV="ssh -o ConnectTimeout=20 -o BatchMode=yes $VPS"
[ -f .env ] || { echo "missing .env: run node scripts/admin-password.mjs first"; exit 1; }

echo "-> build"
node scripts/build-web.mjs
(cd contracts && forge build >/dev/null)

echo "-> upload"
tar -czf - serve.mjs server scripts sdk config web web-src/index.html LARP-AUDIT.md brand.json package.json package-lock.json \
  contracts/out/Lifeboat.sol contracts/out/Cover.sol contracts/out/Canary.sol \
  data/journal.jsonl data/fork-run.json data/fork-state.json data/nums.json data/abi.json data/token-slots.json \
  | $SSHV "set -e
    id canarium >/dev/null 2>&1 || useradd --system --home-dir $APP --shell /usr/sbin/nologin canarium
    systemctl stop canarium canarium-fork 2>/dev/null || true
    mkdir -p $APP
    rm -rf $APP/web $APP/server $APP/scripts $APP/sdk
    tar -xzf - -C $APP
    cd $APP && npm ci --omit=dev --no-audit --no-fund --loglevel=error && rm -rf $APP/.npm
    chown -R canarium:canarium $APP"
$SSHV "umask 077; cat > /etc/canarium.env" < .env
# Ask Canarium (/api/ask) reads ANTHROPIC_API_KEY from this file. PLACEHOLDER ONLY: put the real key in on the VPS by
# hand (sudo nano /etc/canarium.env); it is never copied from this PC and never written into the repo or web/.
$SSHV "grep -q '^ANTHROPIC_API_KEY=' /etc/canarium.env || echo 'ANTHROPIC_API_KEY=REPLACE_ON_VPS' >> /etc/canarium.env"

$SSHV "cat > /etc/systemd/system/canarium-fork.service" <<UNIT
[Unit]
Description=Canarium mainnet fork (anvil :8690 osaka + read-only proxy :8691 + journal replay)
After=network.target
[Service]
User=canarium
WorkingDirectory=$APP
Environment=HOME=$APP
Environment=ANVIL=/usr/local/bin/anvil
Environment=ANVIL_ARGS=--prune-history
ExecStart=/usr/local/bin/node scripts/fork.mjs
Restart=always
RestartSec=10
MemoryMax=260M
[Install]
WantedBy=multi-user.target
UNIT

$SSHV "cat > /etc/systemd/system/canarium.service" <<UNIT
[Unit]
Description=Canarium site + API on 127.0.0.1:$PORT
After=canarium-fork.service
Requires=canarium-fork.service
[Service]
User=canarium
WorkingDirectory=$APP
Environment=PORT=$PORT
EnvironmentFile=/etc/canarium.env
ExecStartPre=/bin/sh -c 'for i in \$(seq 1 90); do [ -f $APP/data/fork.pid ] && exit 0; sleep 2; done; exit 1'
ExecStart=/usr/local/bin/node serve.mjs
Restart=always
RestartSec=10
MemoryMax=180M
[Install]
WantedBy=multi-user.target
UNIT

$SSHV "set -e; rm -f $APP/data/fork.pid; systemctl daemon-reload; systemctl enable canarium-fork canarium >/dev/null 2>&1; systemctl restart canarium-fork; systemctl restart canarium"

$SSHV "cat > /etc/nginx/sites-available/canarium" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN www.$DOMAIN;
    client_max_body_size 1m;
    gzip on;
    gzip_types text/css application/javascript text/javascript application/json image/svg+xml application/octet-stream;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
EOF
$SSHV "set -e; ln -sfn /etc/nginx/sites-available/canarium /etc/nginx/sites-enabled/canarium; nginx -t 2>&1 | tail -1; systemctl reload nginx"
$SSHV "certbot --nginx -n --agree-tos --register-unsafely-without-email --keep-until-expiring --redirect -d $DOMAIN -d www.$DOMAIN && systemctl reload nginx" \
  || echo "!! certbot failed (behind Cloudflare: HTTP-01 still works if the record is proxied and SSL mode is not 'Full strict' yet)"

echo "-> checks"
sleep 5
$SSHV "systemctl is-active canarium-fork canarium; journalctl -u canarium-fork -n 5 --no-pager | tail -5; journalctl -u canarium -n 3 --no-pager | tail -3; free -m | sed -n 2p"
curl -s -o /dev/null -w "  https://$DOMAIN %{http_code}\n" "https://$DOMAIN/" || true
