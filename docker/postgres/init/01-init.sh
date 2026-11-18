#!/bin/bash
# Crea las BD por servicio (ADR-003). Cada servicio gestiona su propio esquema y datos iniciales.
set -e
for db in gateway engine directory reporting notif; do
  psql -U "$POSTGRES_USER" -tc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 || \
  psql -U "$POSTGRES_USER" -c "CREATE DATABASE $db"
done
