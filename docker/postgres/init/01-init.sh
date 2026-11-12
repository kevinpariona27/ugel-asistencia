#!/bin/bash
# Crea las BD por servicio (ADR-003) y siembra datos sinteticos en directory (ajuste 4: solo sinteticos)
set -e
for db in gateway engine directory reporting notif; do
  psql -U "$POSTGRES_USER" -tc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 || \
  psql -U "$POSTGRES_USER" -c "CREATE DATABASE $db"
done
psql -U "$POSTGRES_USER" -d directory -f /seed.sql
