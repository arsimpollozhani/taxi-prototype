#!/bin/bash
set -Eeuo pipefail

# Runs only when the postgres volume is first initialized.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v trip_user="$TRIP_DB_USER" \
  -v trip_password="$TRIP_DB_PASSWORD" \
  -v fleet_user="$FLEET_DB_USER" \
  -v fleet_password="$FLEET_DB_PASSWORD" <<'EOSQL'
CREATE ROLE :"trip_user" LOGIN PASSWORD :'trip_password';
CREATE DATABASE trip_db OWNER :"trip_user";
REVOKE CONNECT ON DATABASE trip_db FROM PUBLIC;
GRANT CONNECT ON DATABASE trip_db TO :"trip_user";

CREATE ROLE :"fleet_user" LOGIN PASSWORD :'fleet_password';
CREATE DATABASE fleet_db OWNER :"fleet_user";
REVOKE CONNECT ON DATABASE fleet_db FROM PUBLIC;
GRANT CONNECT ON DATABASE fleet_db TO :"fleet_user";
EOSQL
