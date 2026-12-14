#!/bin/sh
# Nightly answer test (run by launchd, see scripts/com.aureka.tara-eval.plist):
# starts the database if needed, answers up to $BUDGET new or changed test questions, re-scores all the rest for free,
# and records the run (shown on /admin). Report: eval/reports/hallucination-latest.md, log: eval/reports/nightly.log
cd "$(dirname "$0")/.." || exit 1
export PATH=/opt/homebrew/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin
mkdir -p eval/reports
sh scripts/db.sh status >/dev/null 2>&1 || sh scripts/db.sh start >/dev/null
echo "=== $(date '+%Y-%m-%d %H:%M') ===" >> eval/reports/nightly.log
node eval/hallucination.ts --budget="${BUDGET:-20}" 2>&1 | grep -v '"level"' >> eval/reports/nightly.log
