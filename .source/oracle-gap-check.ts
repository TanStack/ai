import { cache } from '@tanstack-source/ci'
import type { StepContext } from '@tanstack-source/ci'

// The oracle gap check, shared by the `oracles` job of pr.ts and by oracles-sweep.ts.
// It checks each package that has oracles. A package's oracle files import the dist of its workspace dependencies,
// so these build first (Nx builds their own dependencies through ^build). --source takes one comma list: a repeated
// --source keeps only the last. The baseline that records which code each test reaches holds every test of the
// @tanstack/ai oracles in memory: it ran out of a 6 GB heap, and with 12 GB the container killed it. So the jobs run
// on an xlarge container (8 vCPU, 24 GB), with a 20 GB heap. One context peaked at 6.4 GB, so the check runs 3.
// oracle-gaps exits 0 also when it finds gaps, so the check reads its last `done` line: only
// `done completed, 0 gaps` passes, and a provisional report (a failing oracle) fails. It prints summary.md in each
// case where it exists. A branch without a package's oracle config has nothing to check there. Every part runs, and
// the script fails at the end when one of them failed.
//
// Each `part` line checks one owned source file, in as many slices as its last field. Slice k of n judges the
// mutants whose number is k modulo n (--only with every such id up to the part's limit; ids past the file's last
// mutant are ignored). ORACLE_CELL `p.k` runs only slice k of part p, so CI runs each slice as a parallel matrix
// cell, and oracleCells lists them. A part that changes much code gets more slices, so no cell judges hundreds of
// mutants. Every part runs all the laws of its package, and the slices together judge the same mutants as one run
// of all the files. ORACLE_SHARD `p` (the sweep) runs all of part p in one run.
//
// With ORACLE_BASE set (a pull request), a package that the pull request does not affect is skipped, and only the
// mutants on lines changed since the merge base with ORACLE_BASE are judged (--diff-base): a full check of every
// owned line takes longer than a pull request job can run. On a pull request the check also stops at the first gap
// line (oracle-gaps has no flag for it): a gap is final for its mutant, and the rest only lengthens a failing job.
// Without ORACLE_BASE (a push to main), every owned line is judged and the full report prints.
//
// The evidence store of oracle-gaps lives under TMPDIR, which the check sets to ~/.oracle-gaps, so the job's cache
// keeps it between runs (oracleStoreCache): a run judges again only what changed since the cached run. The ORACLE_*
// variables of this script are unset before oracle-gaps starts, because the store keys a run by the environment that
// it reads.
export const oracleGapCheck = `
set -o pipefail
failed=0
base=\${ORACLE_BASE:-}
cell=\${ORACLE_CELL:-}
shard=\${ORACLE_SHARD:-}
unset ORACLE_BASE ORACLE_CELL ORACLE_SHARD
diff=
if [ -n "$base" ]; then
  diff="--diff-base $(git merge-base "$base" HEAD)"
fi
store="$HOME/.oracle-gaps"
mkdir -p "$store"
check() {
  project=$1 dir=$2 sources=$3 deps=$4 only=$5
  if [ -n "$base" ]; then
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
  fifo=$(mktemp -u)
  mkfifo "$fifo"
  code=0
  stopped=
  # Its own process group (set -m), so a kill reaches pnpm's node child too.
  set -m
  TMPDIR="$store" NODE_OPTIONS=--max-old-space-size=20480 pnpm exec oracle-gaps --package "$dir" --source "$sources" --config vitest.oracle.config.ts --seed 1 --contexts 3 $diff $only >"$fifo" 2>&1 &
  pid=$!
  set +m
  while IFS= read -r line; do
    printf '%s\n' "$line" | tee -a "$log"
    case "$line" in
      "oracle-gaps: gap "*)
        if [ -n "$base" ] && [ -z "$stopped" ]; then
          stopped=1
          kill -TERM -- "-$pid" 2>/dev/null || true
        fi
        ;;
    esac
  done <"$fifo"
  wait "$pid" || code=$?
  rm -f "$fifo"
  if [ -n "$stopped" ]; then
    echo "$project: stopped at the first gap (above). Rerun it with --only <id>; the full report comes when no gap is left."
    failed=1
    return 0
  fi
  # A slice's ids run past the file's last mutant, and oracle-gaps notes the extra ones. With no such note, the file
  # has more mutants than the part's limit, and the ones past it go unjudged.
  if [ -n "$only" ] && ! grep -q 'are no mutant of this run' "$log"; then
    echo "$project: $sources has more mutants than its part's limit. Raise the limit in .source/oracle-gap-check.ts."
    failed=1
    return 0
  fi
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
n=0
# part <project> <dir> <source> <deps> <slices> <limit>
part() {
  n=$((n + 1))
  if [ -n "$shard" ] && [ "$shard" != "$n" ]; then
    return 0
  fi
  if [ -z "$cell" ]; then
    check "$1" "$2" "$3" "$4" ""
    return 0
  fi
  k=1
  while [ "$k" -le "$5" ]; do
    if [ "$cell" = "$n.$k" ]; then
      only=
      if [ "$5" -gt 1 ]; then
        id=\${3#src/}
        # Repeated --only flags of 400 ids each: one long argument passes Linux's 128 KB limit.
        only=$(seq "$k" "$5" "$6" | awk -v id="$id" '{ printf (NR % 400 == 1 ? " --only %s:M%s" : ",%s:M%s"), id, $0 }')
      fi
      check "$1" "$2" "$3" "$4" "$only"
    fi
    k=$((k + 1))
  done
}
part @tanstack/ai packages/ai src/activities/chat/index.ts @tanstack/ai-utils,@tanstack/ai-event-client 4 8000
part @tanstack/ai packages/ai src/activities/chat/stream/processor.ts @tanstack/ai-utils,@tanstack/ai-event-client 2 6000
part @tanstack/ai packages/ai src/activities/chat/messages.ts @tanstack/ai-utils,@tanstack/ai-event-client 1 0
part @tanstack/ai packages/ai src/utilities/subagent-wire.ts @tanstack/ai-utils,@tanstack/ai-event-client 1 0
part @tanstack/ai packages/ai src/utilities/model-call-step.ts @tanstack/ai-utils,@tanstack/ai-event-client 1 0
part @tanstack/ai-persistence packages/ai-persistence src/subagent-runs.ts @tanstack/ai 1 0
rm -rf "$store"/oracle-gaps-*/out
exit "$failed"
`

// One matrix cell for each slice of each part above, as \`part.slice\`.
export const oracleCells = [
  '1.1',
  '1.2',
  '1.3',
  '1.4',
  '2.1',
  '2.2',
  '3.1',
  '4.1',
  '5.1',
  '6.1',
]

// Restores the evidence store of a cell, and saves it when the job passes. A cell first takes its own last store,
// then the sweep's store of its part on main (`oracle-store-<part>-`), which holds every mutant of the part.
export const oracleStoreCache = (ctx: StepContext, name: string) =>
  cache({
    key: `oracle-store-${name}-${ctx.head}`,
    paths: ['~/.oracle-gaps'],
    restoreKeys: [
      `oracle-store-${name}-`,
      `oracle-store-${name.split('.')[0]}-`,
    ],
  }).do(ctx)
