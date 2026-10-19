/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - FREESTANDING STRING AND MEMORY LIBRARY
 * ============================================================================
 *
 * A complete freestanding replacement for the parts of <string.h> the kernel
 * needs. There is no libc linked in, so without this the kernel cannot even
 * print a boot banner.
 *
 * THE MEMCPY TRICK YOU WILL SEE
 * memcpy and memset use a volatile destination pointer. Without it, GCC
 * recognizes the byte-copy loop, proves it is equivalent to memcpy, and emits
 * a call to memcpy -- which is the function we are defining. That is infinite
 * recursion and it fails at link time or, worse, at runtime. The volatile
 * qualifier defeats that pattern-recognition optimization. This is a real,
 * well-known freestanding-C hazard, not a workaround for a bad compiler.
 *
 * WHY WE DO NOT DEFINE strdup
 * strdup allocates, so it needs the heap. The heap is initialised using
 * memset, which lives here. Defining strdup in this file would create a
 * circular dependency between string.c and heap.c. strdup therefore belongs
 * in the VMX loader and the VFS, which are layered above the heap.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_STRING_H
#define VOLTRAPLAY_STRING_H

#include "vtypes.h"

// ----------------------------------------------------------------------------
// MEMORY BLOCK OPERATIONS
// ----------------------------------------------------------------------------

void *memset(void *dest, int value, size_t count);
void *memcpy(void *dest, const void *src, size_t count);
void *memmove(void *dest, const void *src, size_t count);
int   memcmp(const void *a, const void *b, size_t count);
void *memchr(const void *s, int value, size_t count);
void *memrchr(const void *s, int value, size_t count);
void *memset_pattern(void *s, int value, size_t count);

// ----------------------------------------------------------------------------
// STRING OPERATIONS
// ----------------------------------------------------------------------------

size_t strlen(const char *s);
int    strcmp(const char *a, const char *b);
int    strncmp(const char *a, const char *b, size_t n);
int    stricmp(const char *a, const char *b);
int    strnicmp(const char *a, const char *b, size_t n);
char  *strcpy(char *dest, const char *src);
char  *strncpy(char *dest, const char *src, size_t n);
char  *strcat(char *dest, const char *src);
char  *strncat(char *dest, const char *src, size_t n);
char  *strchr(const char *s, int c);
char  *strrchr(const char *s, int c);
char  *strstr(const char *haystack, const char *needle);
char  *strcasestr(const char *haystack, const char *needle);
char  *strtok_r(char *s, const char *delimiters, char **save_ptr);

// ----------------------------------------------------------------------------
// CASE CONVERSION
// ----------------------------------------------------------------------------

char  *str_tolower(char *s);
char  *str_toupper(char *s);
char  *str_tolower_copy(const char *src, char *dest, size_t dest_size);
char  *str_toupper_copy(const char *src, char *dest, size_t dest_size);

// ----------------------------------------------------------------------------
// NUMBER TO STRING
//
// These write into a caller-supplied buffer and return a pointer to the start
// of that buffer. There is no returning-a-pointer-to-static design here,
// because the kernel is heavily multithreaded once the scheduler starts and a
// shared static buffer would be a data race.
// ----------------------------------------------------------------------------

char *itoa(int32_t value, char *buffer, int base, bool uppercase);
char *utoa(uint32_t value, char *buffer, int base, bool uppercase);
char *ultoa(uint64_t value, char *buffer, int base, bool uppercase);
char *ftoa_fixed(float value, int decimals, char *buffer);
char *hex_dump(const void *data, size_t length, char *buffer, size_t buffer_size);

// ----------------------------------------------------------------------------
// BOUNDED VARIANTS
//
// The unbounded versions above are correct C but dangerous in a kernel: a
// malformed VMX header or an oversized user string will happily overrun a
// fixed-size field. Every function here takes the destination size and cannot
// write past it. Prefer these in all parsing code.
// ----------------------------------------------------------------------------

char *strcpy_bounded(char *dest, const char *src, size_t dest_size);
char *strncpy_bounded(char *dest, const char *src, size_t n, size_t dest_size);
char *strcat_bounded(char *dest, const char *src, size_t dest_size);
size_t strlcpy(char *dest, const char *src, size_t dest_size);   // returns source length

// ----------------------------------------------------------------------------
// PATH AND TOKEN HELPERS
//
// The VFS and the VMX loader resolve paths constantly. These do it without
// allocating, which matters because they run before the heap exists.
// ----------------------------------------------------------------------------

char *str_trim(char *s);
bool  str_starts_with(const char *s, const char *prefix);
bool  str_ends_with(const char *s, const char *suffix);
bool  str_equals_ignore_case(const char *a, const char *b);
int   str_count_char(const char *s, char c);
const char *str_skip_whitespace(const char *s);
bool  str_is_all_digits(const char *s);
bool  str_is_valid_identifier(const char *s);

// ----------------------------------------------------------------------------
// NUMERIC PARSING
//
// strtol-style parsing is needed by the launcher (user-entered settings),
// the store (version comparisons), and the VMX header reader. These validate
// strictly and report overflow rather than silently wrapping.
// ----------------------------------------------------------------------------

int32_t  str_to_i32(const char *s, int base, bool *ok);
uint32_t str_to_u32(const char *s, int base, bool *ok);
uint64_t str_to_u64(const char *s, int base, bool *ok);
int64_t  str_to_i64(const char *s, int base, bool *ok);
float    str_to_f32(const char *s, bool *ok);

// Fixed-point comparison for version strings such as "2.11.4". Returns
// negative, zero, or positive. Used to decide whether an update is needed.
int str_compare_versions(const char *a, const char *b);

// ----------------------------------------------------------------------------
// DEDICATED HASHING
//
// The VMX loader verifies cartridge integrity, so it needs a real hash, not a
// checksum. This is FNV-1a 32-bit: fast, no table, good enough avalanche for
// detecting accidental corruption. It is explicitly NOT a cryptographic hash
// and must not be used for signature verification, which uses the SHA-256
// implementation in the crypto module.
// ----------------------------------------------------------------------------

uint32_t fnv1a_32(const void *data, size_t length);
uint32_t crc32(const void *data, size_t length);

#endif /* VOLTRAPLAY_STRING_H */