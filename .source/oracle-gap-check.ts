// The oracle gap check, shared by the `oracles` job of pr.ts and by oracles-sweep.ts.
// It checks each package that has oracles. A package's oracle files import the dist of its workspace dependencies,
// so these build first (Nx builds their own dependencies through ^build). --source takes one comma list: a repeated
// --source keeps only the last. The baseline that records which code each test reaches holds every test of the
// @tanstack/ai oracles in memory: it ran out of a 6 GB heap, and with 12 GB the container killed it. So the jobs run
// on an xlarge container, and the check gets a 24 GB heap and one context (--contexts 1). oracle-gaps
// exits 0 also when it finds gaps, so the check reads its last `done` line: only `done completed, 0 gaps` passes,
// and a provisional report (a failing oracle) fails. It prints summary.md in each case where it exists. A branch
// without a package's oracle config has nothing to check there. Every package runs, and the script fails at the end
// when one of them failed.
//
// With ORACLE_BASE set (a pull request), a package that the pull request does not affect is skipped, and only the
// mutants on lines changed since the merge base with ORACLE_BASE are judged (--diff-base): a full check of every
// owned line takes longer than a pull request job can run. Without it (a push to main), every owned line is judged.
export const oracleGapCheck = `
set -o pipefail
failed=0
diff=
if [ -n "\${ORACLE_BASE:-}" ]; then
  diff="--diff-base $(git merge-base "$ORACLE_BASE" HEAD)"
fi
check() {
  project=$1 dir=$2 sources=$3 deps=$4
  if [ -n "\${ORACLE_BASE:-}" ]; then
    affected=$(pnpm exec nx show projects --affected --projects="$project" --json)
    if ! echo "$affected" | grep -qF -- "$project"; then
      echo "$project is not affected: no oracle gap check."
      return 0
    fi
  fi
  if [ ! -f "$dir/vitest.oracle.config.ts" ]; then
    echo "$dir has no oracle config: no oracle gap check."
    return 0
  fi
  pnpm exec nx run-many -t build --projects="$deps"
  log=$(mktemp)
  code=0
  NODE_OPTIONS=--max-old-space-size=24576 pnpm exec oracle-gaps --package "$dir" --source "$sources" --config vitest.oracle.config.ts --seed 1 --contexts 1 $diff 2>&1 | tee "$log" || code=$?
  last=$(grep '^oracle-gaps: done ' "$log" | tail -n 1 || true)
  report=$(echo "$last" | sed -n 's/.*, report //p')
  if [ -n "$report" ] && [ -f "$report" ]; then cat "$report"; fi
  if [ "$code" -ne 0 ]; then
    echo "$project: oracle-gaps exited with code $code."
    failed=1
    return 0
  fi
  case "$last" in
    "oracle-gaps: done completed, 0 gaps, report "*) ;;
    *)
      echo "$project: the gap check must end with 0 gaps. Its last done line: $last"
      failed=1
      ;;
  esac
}
check @tanstack/ai packages/ai src/activities/chat/messages.ts,src/activities/chat/stream/processor.ts,src/activities/chat/index.ts,src/utilities/subagent-wire.ts @tanstack/ai-utils,@tanstack/ai-event-client
check @tanstack/ai-persistence packages/ai-persistence src/subagent-runs.ts @tanstack/ai
exit "$failed"
`
