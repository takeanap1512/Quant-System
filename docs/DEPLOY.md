# Deploying to Azure (Student subscription)

Target layout, chosen to fit the free allowances so the only recurring cost is one public IP:

| Machine | Azure service | Runs | Compose profile |
| :--- | :--- | :--- | :--- |
| VM-A | B2ats v2 (2 vCPU AMD, 1 GB), public IP | Caddy, API + matching engine, market-data worker, Redis | `edge` |
| VM-B | B2pts v2 (2 vCPU ARM, 1 GB), private only | Web app, Uptime Kuma, Dozzle | `web` |
| Database | PostgreSQL Flexible Server B1ms, private access | PostgreSQL 16 | n/a |

A single larger VM also works: use `COMPOSE_PROFILES=edge,web`, leave `WEB_UPSTREAM` unset, and
set the repository variable `WEB_PLATFORMS=linux/amd64`.

> Check the Free Services blade in the portal before creating anything: confirm which VM sizes
> still have free hours, that the P6 disk and PostgreSQL B1ms offers are listed, and how many
> months of the 12 remain. Set a **Cost Management budget alert at 5 USD/month** first.

## 1. Azure resources

1. Resource group and virtual network in **Southeast Asia** (Singapore). Do not use a US region:
   Binance refuses connections from US addresses and the worker would receive no prices.
2. Two subnets: one for VMs, one delegated to PostgreSQL Flexible Server.
3. PostgreSQL Flexible Server: version 16, Burstable **B1ms**, 32 GB, **private access** in the
   delegated subnet. Create database `qts` and a login for the app.
4. VM-A: Ubuntu 24.04, **B2ats v2**, OS disk **Premium SSD P6 (64 GB)**, static public IP.
5. VM-B: Ubuntu 24.04 **ARM64**, **B2pts v2**, OS disk P6, no public IP.
6. Network security group:
   - VM-A inbound: 80 and 443 from anywhere; 22 from your own IP only.
   - VM-B inbound: 3000 and 22 from the VM subnet only.
7. Point your domain's A record at VM-A's public IP.

## 2. Prepare each VM

```bash
sudo apt update && sudo apt -y upgrade
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER

# 1 GB machines need swap as a safety net.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swap.conf && sudo sysctl --system

# Hardening
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && sudo systemctl restart ssh
sudo apt -y install fail2ban unattended-upgrades

sudo mkdir -p /opt/qts/infra && sudo chown -R $USER /opt/qts
```

Copy `infra/docker-compose.prod.yml`, `infra/Caddyfile` and `infra/scripts/` to `/opt/qts/infra/`
on both VMs, then create `/opt/qts/infra/.env.prod` from `infra/.env.prod.example`:

- VM-A: `COMPOSE_PROFILES=edge`, `WEB_UPSTREAM=<VM-B private IP>:3000`
- VM-B: `COMPOSE_PROFILES=web`
- Generate `JWT_ACCESS_SECRET` and `API_SECRET_MASTER_KEY` with `openssl rand -hex 32`.
  **Back up `API_SECRET_MASTER_KEY` somewhere safe**: without it every stored API secret is unreadable.

Log each VM in to the registry once: `docker login ghcr.io` with a token that has `read:packages`.
From VM-A, run `ssh-keygen` and add the public key to VM-B so the deploy step can reach it.

## 3. CI/CD

`.github/workflows/ci.yml` tests every push, and on `main` builds the three images, pushes them
to GHCR, runs `prisma migrate deploy`, and restarts the stack.

Repository settings:

| Kind | Name | Value |
| :--- | :--- | :--- |
| Variable | `DEPLOY_ENABLED` | `true` once the servers are ready |
| Variable | `WEB_PLATFORMS` | leave unset for the ARM web VM; `linux/amd64` otherwise |
| Secret | `DEPLOY_HOST` | VM-A public IP |
| Secret | `DEPLOY_USER` | SSH user on both VMs |
| Secret | `DEPLOY_SSH_KEY` | private key allowed on VM-A |
| Secret | `WEB_HOST_PRIVATE` | VM-B private IP (omit on a single VM) |

A deploy restarts the API, so the matching engine is offline for a few seconds. Nothing is lost:
resting orders live in PostgreSQL and are reloaded on start, and the first quote after the restart
fills anything that crossed in the meantime.

First deploy by hand, on VM-A then VM-B:

```bash
cd /opt/qts/infra
docker compose -f docker-compose.prod.yml --env-file .env.prod pull
# VM-A only:
docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps api \
  sh -c 'cd /repo/packages/db && ./node_modules/.bin/prisma migrate deploy'
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --wait
```

## 4. Backups

PostgreSQL Flexible Server keeps its own point-in-time backups. `infra/scripts/backup.sh` adds an
off-site copy in Cloudflare R2 that survives losing the Azure subscription. Add to cron on VM-A:

```
15 2 * * *  /opt/qts/infra/scripts/backup.sh >> /var/log/qts-backup.log 2>&1
```

Prove a backup restores before you rely on it: create an empty database, run
`TARGET_DATABASE_URL=... infra/scripts/restore.sh <file>`, start an API against it and confirm the
log shows no reconciliation failure.

## 5. Monitoring and alerts

- **Ledger reconciliation** runs inside the API every 5 minutes and sends a Telegram message if
  the books stop balancing. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
- **Uptime Kuma** (VM-B): `ssh -L 3001:127.0.0.1:3001 -J user@VM-A user@VM-B`, open
  `http://localhost:3001`, add an HTTP monitor for `https://<domain>/api/health` and one for
  `https://<domain>/login`, and attach a Telegram notification. Because it runs on the other VM,
  it also notices when VM-A itself is down.
- **Dozzle** (VM-B, port 8080 through the same kind of tunnel) shows that VM's container logs.
  On VM-A use `docker compose logs -f api worker`.

## 6. Load test

Run k6 from your own machine, never from the server being measured:

```bash
k6 run -e BASE_URL=https://<domain> load/k6-orders.js
```

The B-series VMs are burstable: sustained CPU above the baseline drains credits and the VM is
throttled. Treat a one-minute run at 100 requests/s with p99 under 200 ms as the target for this
hardware, and watch `docker stats` during the run to confirm no container approaches its memory limit.

## 7. Before going live

- [ ] `https://<domain>/api/health` returns `{"status":"ok"}` and the certificate is valid
- [ ] Trade page shows a moving bid/ask (worker reaches Binance from this region)
- [ ] A market order fills; a limit order rests and fills when the price crosses
- [ ] `examples/bot.py` works with a freshly created API key
- [ ] Telegram receives a test alert; Uptime Kuma monitors are green
- [ ] A backup was restored successfully into an empty database
- [ ] Budget alert exists; PostgreSQL has no public access; ports 3000, 3001, 5432, 6379, 8080 are not reachable from the internet
