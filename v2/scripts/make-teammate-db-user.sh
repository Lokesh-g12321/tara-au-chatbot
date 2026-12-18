#!/bin/sh
# Creates a limited Neon database user for a teammate and writes its connection string into v2/.env.teammate.
#   sh scripts/make-teammate-db-user.sh [role-name]          (default role: tara_teammate)
# The user can READ everything (knowledge: documents, chunks, rate_tables, content_changes) but WRITE only the app's
# own tables (conversations, messages, feedback, callbacks, llm_calls, eval_results, eval_runs), so running Tara or the
# tests works while the live knowledge base cannot be changed. The password is generated here and never printed.
# Uses the admin connection in v2/.env.local. Works around ISP DNS that refuses *.neon.tech (resolves via 1.1.1.1).
set -e
cd "$(dirname "$0")/.."
ROLE="${1:-tara_teammate}"
PSQL=/opt/homebrew/opt/postgresql@18/bin/psql
ADMIN=$(grep '^DATABASE_URL_UNPOOLED=' .env.local | head -1 | cut -d= -f2- | tr -d '"')
POOLED=$(grep '^DATABASE_URL=' .env.local | head -1 | cut -d= -f2- | tr -d '"')
[ -n "$ADMIN" ] && [ -n "$POOLED" ] || { echo "DATABASE_URL / DATABASE_URL_UNPOOLED missing in .env.local"; exit 1; }
HOST=$(printf '%s' "$ADMIN" | sed -E 's#^[a-z]+://[^@]+@([^/:?]+).*#\1#')
IP=$(nslookup "$HOST" 1.1.1.1 2>/dev/null | awk '/^Address: /{print $2}' | grep -v ':' | head -1)
case "$ADMIN" in *\?*) CONN="$ADMIN&hostaddr=$IP" ;; *) CONN="$ADMIN?hostaddr=$IP" ;; esac
[ -n "$IP" ] || CONN="$ADMIN"
PW=$(openssl rand -hex 20)

"$PSQL" "$CONN" -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$ROLE') THEN EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L', '$ROLE', '$PW');
  ELSE EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', '$ROLE', '$PW'); END IF;
END \$\$;
GRANT CONNECT ON DATABASE "$(printf '%s' "$ADMIN" | sed -E 's#^[^/]+//[^/]+/([^?]+).*#\1#')" TO "$ROLE";
GRANT USAGE ON SCHEMA public TO "$ROLE";
GRANT SELECT ON ALL TABLES IN SCHEMA public TO "$ROLE";
GRANT INSERT, UPDATE ON conversations, messages, feedback, callbacks, llm_calls, eval_results, eval_runs TO "$ROLE";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "$ROLE";
SQL

# pooled URL with the new user and password instead of the admin's
NEWURL=$(printf '%s' "$POOLED" | sed -E "s#^([a-z]+://)[^:]+:[^@]+@#\1$ROLE:$PW@#")
umask 077
if [ -f .env.teammate ]; then
  grep -v '^DATABASE_URL=' .env.teammate > .env.teammate.tmp
  awk -v u="DATABASE_URL=$NEWURL" '/^# Knowledge base/{print; print u; next} {print}' .env.teammate.tmp > .env.teammate
  rm -f .env.teammate.tmp
else
  printf 'DATABASE_URL=%s\n' "$NEWURL" > .env.teammate
fi
chmod 600 .env.teammate
echo "Done: user '$ROLE' created (read knowledge, write chat/log tables only). Its connection string is in v2/.env.teammate."
