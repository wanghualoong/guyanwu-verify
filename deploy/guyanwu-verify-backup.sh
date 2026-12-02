#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="${APP_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-${APP_ROOT}/../guyanwu-verify-backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
HOSTNAME_SHORT="$(hostname -s 2>/dev/null || hostname)"
TIMESTAMP="$(date +"%Y%m%d-%H%M%S")"
APP_PARENT="$(dirname "${APP_ROOT}")"
APP_NAME="$(basename "${APP_ROOT}")"
ARCHIVE_PATH="${BACKUP_DIR}/${HOSTNAME_SHORT}-${APP_NAME}-${TIMESTAMP}.tar.gz"

mkdir -p "${BACKUP_DIR}"

tar -czf "${ARCHIVE_PATH}" \
  -C "${APP_PARENT}" \
  --exclude="${APP_NAME}/.git" \
  --exclude="${APP_NAME}/tmp" \
  --exclude="${APP_NAME}/verify.log" \
  --exclude="${APP_NAME}/verify-app/*.log" \
  "${APP_NAME}"

find "${BACKUP_DIR}" \
  -type f \
  -name "${HOSTNAME_SHORT}-${APP_NAME}-*.tar.gz" \
  -mtime "+${RETENTION_DAYS}" \
  -delete

echo "Backup created: ${ARCHIVE_PATH}"
