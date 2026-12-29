// Checks the files written by cases.js with Go's roaring. Usage: interop <dir> <cases>
package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"github.com/RoaringBitmap/roaring/v2"
	"github.com/RoaringBitmap/roaring/v2/roaring64"
)

func check(ok bool, format string, args ...any) {
	if !ok {
		fmt.Fprintf(os.Stderr, "go: "+format+"\n", args...)
		os.Exit(1)
	}
}

// bitmap is what *roaring.Bitmap and *roaring64.Bitmap have in common.
type bitmap[T any] interface {
	UnmarshalBinary([]byte) error
	ToBytes() ([]byte, error)
	Validate() error
	RunOptimize()
}

func run[T bitmap[T]](dir string, width, i int, empty func() T, equals func(T, T) bool,
	operations map[string]func(T, T) T) {
	read := func(name string) []byte {
		data, err := os.ReadFile(filepath.Join(dir, "js", fmt.Sprintf("%d.%d.%s", width, i, name)))
		check(err == nil, "%v", err)
		return data
	}
	toBytes := func(b T) []byte {
		data, err := b.ToBytes()
		check(err == nil, "%v", err)
		return data
	}
	load := func(name string) T {
		data := read(name)
		b := empty()
		err := b.UnmarshalBinary(data)
		check(err == nil, "%d.%d.%s: %v", width, i, name, err)
		err = b.Validate()
		check(err == nil, "%d.%d.%s: invalid: %v", width, i, name, err)
		check(bytes.Equal(toBytes(b), data), "%d.%d.%s: different bytes", width, i, name)
		return b
	}
	a, b := load("a"), load("b")
	for name, operation := range operations {
		result := operation(a, b)
		check(equals(result, load(name)), "%d.%d.%s: different values", width, i, name)
		path := filepath.Join(dir, "go", fmt.Sprintf("%d.%d.%s", width, i, name))
		check(os.WriteFile(path, toBytes(result), 0o644) == nil, "cannot write %s", path)
	}
	c := load("noruns")
	check(equals(a, c), "%d.%d.noruns: different values", width, i)
	c.RunOptimize()
	check(bytes.Equal(toBytes(c), read("optimized")), "%d.%d.optimized: different bytes", width, i)
}

func main() {
	dir := os.Args[1]
	cases, _ := strconv.Atoi(os.Args[2])
	for i := 0; i < cases; i++ {
		run(dir, 32, i, roaring.New,
			func(x, y *roaring.Bitmap) bool { return x.Equals(y) },
			map[string]func(x, y *roaring.Bitmap) *roaring.Bitmap{
				"and": roaring.And, "or": roaring.Or, "xor": roaring.Xor, "andNot": roaring.AndNot,
			})
		run(dir, 64, i, roaring64.New,
			func(x, y *roaring64.Bitmap) bool { return x.Equals(y) },
			map[string]func(x, y *roaring64.Bitmap) *roaring64.Bitmap{
				"and": roaring64.And, "or": roaring64.Or, "xor": roaring64.Xor, "andNot": roaring64.AndNot,
			})
	}
	fmt.Printf("go: agrees with our files (%d cases, 32-bit and 64-bit)\n", cases)
}
