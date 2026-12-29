// Checks the files written by cases.js with CRoaring. Usage: interop <dir> <cases>
#include <roaring/roaring.h>
#include <roaring/roaring64.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    char *data;
    size_t size;
} bytes_t;

static const char *dir;

#define CHECK(condition, what)                                     \
    if (!(condition)) {                                            \
        fprintf(stderr, "croaring: case %d: %s: %s\n", i, what, #condition); \
        exit(1);                                                   \
    }

static bytes_t read_file(int width, int i, const char *name) {
    char path[4096];
    snprintf(path, sizeof(path), "%s/js/%d.%d.%s", dir, width, i, name);
    FILE *f = fopen(path, "rb");
    CHECK(f != NULL, path);
    fseek(f, 0, SEEK_END);
    bytes_t b = {NULL, (size_t)ftell(f)};
    rewind(f);
    b.data = malloc(b.size);
    CHECK(fread(b.data, 1, b.size, f) == b.size, path);
    fclose(f);
    return b;
}

static void write_file(int width, int i, const char *name, bytes_t b) {
    char path[4096];
    snprintf(path, sizeof(path), "%s/croaring/%d.%d.%s", dir, width, i, name);
    FILE *f = fopen(path, "wb");
    CHECK(f != NULL, path);
    CHECK(fwrite(b.data, 1, b.size, f) == b.size, path);
    fclose(f);
}

#define DEFINE(WIDTH, T, P)                                                   \
    static bytes_t serialize##WIDTH(const T *r) {                             \
        bytes_t b = {NULL, P##_portable_size_in_bytes(r)};                    \
        b.data = malloc(b.size);                                              \
        P##_portable_serialize(r, b.data);                                    \
        return b;                                                             \
    }                                                                         \
    static T *load##WIDTH(int i, const char *name) {                          \
        bytes_t b = read_file(WIDTH, i, name);                                \
        CHECK(P##_portable_deserialize_size(b.data, b.size) == b.size, name); \
        T *r = P##_portable_deserialize_safe(b.data, b.size);                 \
        CHECK(r != NULL, name);                                               \
        const char *reason = NULL;                                            \
        CHECK(P##_internal_validate(r, &reason), name);                       \
        bytes_t again = serialize##WIDTH(r);                                  \
        CHECK(again.size == b.size &&                                         \
              memcmp(again.data, b.data, b.size) == 0, name);                 \
        free(again.data);                                                     \
        free(b.data);                                                         \
        return r;                                                             \
    }                                                                         \
    static void result##WIDTH(int i, const char *name, T *r) {                \
        T *expected = load##WIDTH(i, name);                                   \
        CHECK(P##_equals(r, expected), name);                                 \
        bytes_t b = serialize##WIDTH(r);                                      \
        write_file(WIDTH, i, name, b);                                        \
        free(b.data);                                                         \
        P##_free(expected);                                                   \
        P##_free(r);                                                          \
    }                                                                         \
    static void run##WIDTH(int i) {                                           \
        T *a = load##WIDTH(i, "a");                                           \
        T *b = load##WIDTH(i, "b");                                           \
        result##WIDTH(i, "and", P##_and(a, b));                               \
        result##WIDTH(i, "or", P##_or(a, b));                                 \
        result##WIDTH(i, "xor", P##_xor(a, b));                               \
        result##WIDTH(i, "andNot", P##_andnot(a, b));                         \
        T *c = load##WIDTH(i, "noruns");                                      \
        CHECK(P##_equals(a, c), "noruns");                                    \
        P##_run_optimize(c);                                                  \
        bytes_t optimized = serialize##WIDTH(c);                              \
        bytes_t expected = read_file(WIDTH, i, "optimized");                  \
        CHECK(optimized.size == expected.size &&                              \
              memcmp(optimized.data, expected.data, expected.size) == 0,      \
              "optimized");                                                   \
        free(optimized.data);                                                 \
        free(expected.data);                                                  \
        P##_free(a);                                                          \
        P##_free(b);                                                          \
        P##_free(c);                                                          \
    }

DEFINE(32, roaring_bitmap_t, roaring_bitmap)
DEFINE(64, roaring64_bitmap_t, roaring64_bitmap)

int main(int argc, char **argv) {
    if (argc != 3) return 1;
    dir = argv[1];
    int cases = atoi(argv[2]);
    for (int i = 0; i < cases; i++) {
        run32(i);
        run64(i);
    }
    printf("croaring: agrees with our files (%d cases, 32-bit and 64-bit)\n", cases);
    return 0;
}
