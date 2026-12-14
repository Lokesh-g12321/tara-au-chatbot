#!/bin/sh
# Copy Tara's knowledge base (pages, sections with embeddings, rate tables, change log) from the local database to a
# hosted Postgres, e.g. Neon for the Vercel deployment. Chats, feedback, callbacks and test results are NOT copied.
#   scripts/copy-knowledge.sh "<target DATABASE_URL>"            target must be empty (fresh database)
#   scripts/copy-knowledge.sh "<target DATABASE_URL>" --replace  empties the knowledge tables on the target first
set -e
TARGET="$1"; [ -n "$TARGET" ] || { echo 'usage: scripts/copy-knowledge.sh "<target DATABASE_URL>" [--replace]'; exit 1; }
# If this network's DNS refuses the database host (some ISPs refuse *.neon.tech), set TARGET_HOSTADDR to its IP
# (e.g. from `nslookup <host> 1.1.1.1`); libpq then connects to that IP and still verifies TLS against the host name.
if [ -n "$TARGET_HOSTADDR" ]; then case "$TARGET" in *\?*) TARGET="$TARGET&hostaddr=$TARGET_HOSTADDR" ;; *) TARGET="$TARGET?hostaddr=$TARGET_HOSTADDR" ;; esac; fi
PG=/opt/homebrew/opt/postgresql@18/bin
SRC=postgres://tara@127.0.0.1:5433/tara
TABLES="documents chunks rate_tables content_changes"
cd "$(dirname "$0")/.."

echo "1/3 creating tables on the target (migrations, same bookkeeping as src/db/migrate.ts)"
"$PG/psql" "$TARGET" -qc "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())"
for f in db/migrations/*.sql; do
  n=$(basename "$f")
  [ "$("$PG/psql" "$TARGET" -tAc "select 1 from schema_migrations where name = '$n'")" = "1" ] && continue
  "$PG/psql" "$TARGET" -q -v ON_ERROR_STOP=1 -1 -f "$f" -c "insert into schema_migrations(name) values ('$n')" && echo "   applied $n"
done

HAVE=$("$PG/psql" "$TARGET" -tAc "select count(*) from documents")
if [ "$HAVE" != "0" ]; then
  [ "$2" = "--replace" ] || { echo "target already has $HAVE pages; re-run with --replace to overwrite"; exit 1; }
  echo "   emptying knowledge tables on the target"
  "$PG/psql" "$TARGET" -qc "truncate content_changes, rate_tables, chunks, documents restart identity cascade"
fi

echo "2/3 copying in batches of 2,000 rows (a dropped connection only retries that batch)"
copy_batch() { # table, first id, last id
  "$PG/psql" "$SRC" -qc "\\copy (select * from $1 where id between $2 and $3 order by id) to stdout" \
    | "$PG/psql" "$TARGET" -q -v ON_ERROR_STOP=1 -c "\\copy $1 from stdin"
}
for t in $TABLES; do
  MIN=$("$PG/psql" "$SRC" -tAc "select coalesce(min(id),0) from $t"); MAX=$("$PG/psql" "$SRC" -tAc "select coalesce(max(id),-1) from $t")
  i=$MIN
  while [ "$i" -le "$MAX" ]; do
    j=$((i + 1999)); tries=0
    until copy_batch "$t" "$i" "$j"; do
      tries=$((tries + 1)); [ $tries -lt 4 ] || { echo "   $t rows $i-$j failed 4 times; re-run with --replace"; exit 1; }
      echo "   $t rows $i-$j: connection dropped, retrying ($tries)"
      "$PG/psql" "$TARGET" -qc "delete from $t where id between $i and $j" || true
      sleep 3
    done
    i=$((j + 1))
  done
  echo "   $t done"
done

echo "3/3 fixing id counters and checking counts"
for t in $TABLES; do
  "$PG/psql" "$TARGET" -qtAc "select setval(pg_get_serial_sequence('$t','id'), coalesce((select max(id) from $t), 1))" >/dev/null
done
for t in $TABLES; do
  L=$("$PG/psql" "$SRC" -tAc "select count(*) from $t"); R=$("$PG/psql" "$TARGET" -tAc "select count(*) from $t")
  printf '   %-16s local %-7s target %s%s\n' "$t" "$L" "$R" "$( [ "$L" = "$R" ] || echo '   <- MISMATCH')"
done
echo "done"
