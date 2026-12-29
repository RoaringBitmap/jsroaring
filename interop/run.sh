#!/bin/sh
# Checks that we are compatible with the C, Go and Java libraries: each of them
# reads our bitmaps, recomputes the results, and writes files that we read.
#
# The libraries are not modified. By default, we look for them next to this
# repository; set CROARING, GOROARING, or JAVA_JAR to choose others.
# Usage: interop/run.sh [croaring] [go] [java]
set -e
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
work=$here/work
CROARING=${CROARING:-$root/../CRoaring}
GOROARING=${GOROARING:-$root/../roaring}
JAVA_JAR=${JAVA_JAR:-$(ls -t "$root"/../RoaringBitmap/roaringbitmap/build/libs/roaringbitmap-*[0-9].jar 2>/dev/null | head -1)}
CASES=150 # as in cases.js
tools=${*:-croaring go java}

mkdir -p "$work"
node "$here/cases.js" write "$work"

run_croaring() {
  # shellcheck disable=SC2046
  "${CC:-cc}" -std=c11 -O2 -D_GNU_SOURCE -I"$CROARING/include" -o "$work/interop-c" \
    "$here/interop.c" $(find "$CROARING/src" -name '*.c')
  "$work/interop-c" "$work" $CASES
}

run_go() {
  mkdir -p "$work/gosrc"
  cp "$here/interop.go" "$work/gosrc/main.go"
  cp "$GOROARING/go.sum" "$work/gosrc/go.sum"
  goroaring=$(cd "$GOROARING" && pwd)
  sed -e 's|^module .*|module interop|' -e '/^toolchain/d' "$goroaring/go.mod" >"$work/gosrc/go.mod"
  (
    cd "$work/gosrc"
    go mod edit -require=github.com/RoaringBitmap/roaring/v2@v2.0.0 \
      -replace="github.com/RoaringBitmap/roaring/v2=$goroaring"
    GOFLAGS=-mod=mod go build -o ../interop-go .
  )
  "$work/interop-go" "$work" $CASES
}

run_java() {
  javac -cp "$JAVA_JAR" -d "$work/classes" "$here/Interop.java"
  java -cp "$JAVA_JAR:$work/classes" Interop "$work" $CASES
}

pids=
for tool in $tools; do
  mkdir -p "$work/$tool"
  "run_$tool" &
  pids="$pids $!"
done
failed=0
for pid in $pids; do wait "$pid" || failed=1; done
[ $failed -eq 0 ] || exit 1
# shellcheck disable=SC2086
node "$here/cases.js" check "$work" $tools
