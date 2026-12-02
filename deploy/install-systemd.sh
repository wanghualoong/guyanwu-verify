#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="guyanwu-verify"
APP_ROOT=""
APP_USER=""
NODE_BIN="$(command -v node || true)"
PORT="3080"
HOST="0.0.0.0"
BACKUP_DIR=""
BACKUP_HOUR="03"
BACKUP_MINUTE="15"
RETENTION_DAYS="14"

usage() {
  cat <<'EOF'
Usage:
  sudo bash deploy/install-systemd.sh --app-root /path/to/repo --user appuser [options]

Required:
  --app-root PATH        Project root containing verify-app/server.js
  --user USER            Linux user that should run the service

Optional:
  --node-bin PATH        Node executable path (default: current `node`)
  --port PORT            Service port (default: 3080)
  --host HOST            Service bind host (default: 0.0.0.0)
  --backup-dir PATH      Backup output dir (default: <app-root>/../guyanwu-verify-backups)
  --backup-hour HH       Daily backup hour, 24h format (default: 03)
  --backup-minute MM     Daily backup minute (default: 15)
  --retention-days N     Delete backups older than N days (default: 14)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-root)
      APP_ROOT="$2"
      shift 2
      ;;
    --user)
      APP_USER="$2"
      shift 2
      ;;
    --node-bin)
      NODE_BIN="$2"
      shift 2
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    --host)
      HOST="$2"
      shift 2
      ;;
    --backup-dir)
      BACKUP_DIR="$2"
      shift 2
      ;;
    --backup-hour)
      BACKUP_HOUR="$2"
      shift 2
      ;;
    --backup-minute)
      BACKUP_MINUTE="$2"
      shift 2
      ;;
    --retention-days)
      RETENTION_DAYS="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run this script with sudo." >&2
  exit 1
fi

if [[ -z "${APP_ROOT}" || -z "${APP_USER}" ]]; then
  usage >&2
  exit 1
fi

APP_ROOT="$(cd "${APP_ROOT}" && pwd)"
BACKUP_DIR="${BACKUP_DIR:-${APP_ROOT}/../guyanwu-verify-backups}"
BACKUP_SCRIPT="${APP_ROOT}/deploy/guyanwu-verify-backup.sh"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
BACKUP_SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}-backup.service"
BACKUP_TIMER_FILE="/etc/systemd/system/${SERVICE_NAME}-backup.timer"

if [[ ! -f "${APP_ROOT}/verify-app/server.js" ]]; then
  echo "verify-app/server.js not found under ${APP_ROOT}" >&2
  exit 1
fi

if [[ ! -x "${NODE_BIN}" ]]; then
  echo "Node binary not executable: ${NODE_BIN}" >&2
  exit 1
fi

if [[ ! -x "${BACKUP_SCRIPT}" ]]; then
  chmod +x "${BACKUP_SCRIPT}"
fi

mkdir -p "${BACKUP_DIR}"
chown "${APP_USER}" "${BACKUP_DIR}"

cat > "${SERVICE_FILE}" <<EOF
[Unit]
Description=Guyanwu Verify App
After=network.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_ROOT}/verify-app
Environment=PORT=${PORT}
Environment=HOST=${HOST}
ExecStart=${NODE_BIN} ${APP_ROOT}/verify-app/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > "${BACKUP_SERVICE_FILE}" <<EOF
[Unit]
Description=Backup Guyanwu Verify App
After=network.target

[Service]
Type=oneshot
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_ROOT}
Environment=APP_ROOT=${APP_ROOT}
Environment=BACKUP_DIR=${BACKUP_DIR}
Environment=RETENTION_DAYS=${RETENTION_DAYS}
ExecStart=/usr/bin/env bash ${BACKUP_SCRIPT}
EOF

cat > "${BACKUP_TIMER_FILE}" <<EOF
[Unit]
Description=Daily backup timer for Guyanwu Verify App

[Timer]
OnCalendar=*-*-* ${BACKUP_HOUR}:${BACKUP_MINUTE}:00
Persistent=true
Unit=${SERVICE_NAME}-backup.service

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now "${SERVICE_NAME}.service"
systemctl enable --now "${SERVICE_NAME}-backup.timer"

echo "Installed ${SERVICE_FILE}"
echo "Installed ${BACKUP_SERVICE_FILE}"
echo "Installed ${BACKUP_TIMER_FILE}"
echo
echo "Check service:"
echo "  systemctl status ${SERVICE_NAME}"
echo "  journalctl -u ${SERVICE_NAME} -f"
echo
echo "Run a backup immediately:"
echo "  systemctl start ${SERVICE_NAME}-backup.service"
