#!/bin/sh
# Local Postgres 18 + pgvector for development, isolated in ./.pgdata on port 5433 (does not touch any other Postgres).
# Production uses a managed Postgres with pgvector (see docker-compose.yml / README).
# Postgres 18 on macOS refuses to start without a valid locale (launchd sets none).
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"
PG=/opt/homebrew/opt/postgresql@18/bin
DIR="$(cd "$(dirname "$0")/.." && pwd)/.pgdata"
PORT=${PGPORT:-5433}
case "$1" in
  start)
    if [ ! -d "$DIR" ]; then
      "$PG/initdb" -D "$DIR" -U tara --auth=trust -E UTF8 --locale=en_US.UTF-8 >/dev/null || exit 1
      printf "listen_addresses = '127.0.0.1'\nport = $PORT\nshared_buffers = 128MB\n" >> "$DIR/postgresql.conf"
    fi
    "$PG/pg_ctl" -D "$DIR" -l "$DIR/server.log" -w start >/dev/null && echo "postgres up on 127.0.0.1:$PORT"
    "$PG/psql" -h 127.0.0.1 -p $PORT -U tara -d postgres -tAc "select 1 from pg_database where datname='tara'" | grep -q 1 \
      || "$PG/createdb" -h 127.0.0.1 -p $PORT -U tara tara ;;
  stop) "$PG/pg_ctl" -D "$DIR" -w stop ;;
  status) "$PG/pg_ctl" -D "$DIR" status ;;
  psql) shift; "$PG/psql" -h 127.0.0.1 -p $PORT -U tara -d tara "$@" ;;
  *) echo "usage: db.sh start|stop|status|psql" ;;
esac
