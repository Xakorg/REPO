/**
 * ============================================================================
 * VOLTRA OS KERNEL - FREESTANDING STRING LIBRARY DECLARATIONS
 * ============================================================================
 *
 * The kernel links no libc. These declarations are the full contract; the
 * implementations live in src/string.c and contain no libc calls.
 *
 * Everything here is safe to use from interrupt context EXCEPT the functions
 * that allocate (none of them do -- allocation lives in the VFS layer).
 * ============================================================================
 */

#ifndef STRING_H
#define STRING_H

#include <stddef.h>

// ----------------------------------------------------------------------------
// MEMORY BLOCKS
// ----------------------------------------------------------------------------

void *memcpy(void *dest, const void *src, size_t n);
void *memmove(void *dest, const void *src, size_t n);
void *memset(void *s, int c, size_t n);
int memcmp(const void *s1, const void *s2, size_t n);
void *memchr(const void *s, int c, size_t n);
void *memrchr(const void *s, int c, size_t n);

// ----------------------------------------------------------------------------
// NULL-TERMINATED STRINGS
// ----------------------------------------------------------------------------

char *strcpy(char *dest, const char *src);
char *strncpy(char *dest, const char *src, size_t n);
char *strcat(char *dest, const char *src);
char *strncat(char *dest, const char *src, size_t n);
size_t strlen(const char *str);
size_t strnlen(const char *str, size_t max);
int strcmp(const char *a, const char *b);
int strncmp(const char *a, const char *b, size_t n);
int stricmp(const char *a, const char *b);
int strnicmp(const char *a, const char *b, size_t n);
char *strchr(const char *s, int c);
char *strrchr(const char *s, int c);
char *strstr(const char *haystack, const char *needle);
char *strcasestr(const char *haystack, const char *needle);
char *strcpy_bounded(char *dest, const char *src, size_t dest_size);
char *strncpy_bounded(char *dest, const char *src, size_t n, size_t dest_size);
const char *strrchr_safe(const char *s, char c);
int str_starts_with(const char *s, const char *prefix);
int str_ends_with(const char *s, const char *suffix);
void str_trim(char *s);
char *str_tolower(char *s);
char *str_toupper(char *s);
void reverse(char str[], int length);

// ----------------------------------------------------------------------------
// NUMBER -> STRING CONVERSION
// ----------------------------------------------------------------------------

char *itoa(int num, char *str, int base);
char *utoa(unsigned int num, char *str, int base);
char *ltoa(long num, char *str, int base);
char *ultoa(unsigned long num, char *str, int base);
char *ltoa_base(unsigned long num, char *str, int base, int negative);

#endif // STRING_H
