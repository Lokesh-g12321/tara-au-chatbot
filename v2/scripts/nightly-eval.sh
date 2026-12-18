#!/bin/sh
# Nightly answer test (run by launchd, see scripts/com.aureka.tara-eval.plist):
# starts the database if needed, answers up to $BUDGET new or changed test questions, re-scores all the rest for free,
# and records the run (shown on /admin). Report: eval/reports/hallucination-latest.md, log: eval/reports/nightly.log
cd "$(dirname "$0")/.." || exit 1
export PATH=/opt/homebrew/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin
export LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8
mkdir -p eval/reports
sh scripts/db.sh status >/dev/null 2>&1 || sh scripts/db.sh start >/dev/null
echo "=== $(date '+%Y-%m-%d %H:%M') ===" >> eval/reports/nightly.log
node eval/hallucination.ts --sets=100,multi,250 --budget="${BUDGET:-20}" 2>&1 | grep -v '"level"' >> eval/reports/nightly.log
# RAG report (eval/reports/rag-report.html) rebuilt from the answers above, NO judge calls: the judge is run by hand
# once per 100 new answers (it shares the OpenRouter free quota with answering). Judge model when run: nvidia/nemotron-3-ultra (OpenRouter free, separate quota from Groq), cached
node eval/rag/rag-eval.ts --answer=0 --judge=0 2>&1 | grep -v '"level"' >> eval/reports/nightly.log
