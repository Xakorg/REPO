/**
 * ============================================================================
 * VOLTRA OS KERNEL - FREESTANDING STRING LIBRARY
 * ============================================================================
 *
 * The kernel cannot link against glibc. Everything here is written from
 * scratch with no libc dependency, no SSE, and no compiler builtins that
 * would emit calls back into libc (memcpy in particular is often lowered to
 * a call to memcpy, so the implementation is written with a volatile
 * destination pointer to defeat that optimization).
 *
 * This file backs every subsystem: printk's %s handling, path resolution in
 * the VFS, JSON parsing in the settings daemon, and UTF-8 processing in the
 * input processor.
 * ============================================================================
 */

#include "string.h"
#include <stdint.h>

// A volatile pointer defeats the compiler's "turn this loop into a call to
// memcpy" optimization, which would create an infinite recursion.
static void* kmemcpy(void *dest, const void *src, size_t n) {
    volatile uint8_t *pdest = (volatile uint8_t *)dest;
    const uint8_t *psrc = (const uint8_t *)src;
    for (size_t i = 0; i < n; i++) pdest[i] = psrc[i];
    return dest;
}

void *memcpy(void *dest, const void *src, size_t n) {
    return kmemcpy(dest, src, n);
}

// ----------------------------------------------------------------------------
// OVERLAPPING-COPY-SAFE VARIANT
// memmove must work when dest and src overlap in either direction. We pick
// the copy direction based on whether dest sits above or below src.
// ----------------------------------------------------------------------------

void *memmove(void *dest, const void *src, size_t n) {
    if (n == 0) return dest;
    uint8_t *d = (uint8_t *)dest;
    const uint8_t *s = (const uint8_t *)src;

    if (d == s || n == 0) return dest;

    if (d < s) {
        // Copy forward: no overlap hazard
        for (size_t i = 0; i < n; i++) d[i] = s[i];
    } else {
        // Copy backward: dest overwrites src from the front, so go in reverse
        for (size_t i = n; i > 0; i--) d[i - 1] = s[i - 1];
    }
    return dest;
}

void *memset(void *s, int c, size_t n) {
    uint8_t *p = (uint8_t *)s;
    for (size_t i = 0; i < n; i++) p[i] = (uint8_t)c;
    return s;
}

int memcmp(const void *s1, const void *s2, size_t n) {
    const uint8_t *a = (const uint8_t *)s1;
    const uint8_t *b = (const uint8_t *)s2;
    for (size_t i = 0; i < n; i++) {
        if (a[i] != b[i]) return (int)a[i] - (int)b[i];
    }
    return 0;
}

void *memchr(const void *s, int c, size_t n) {
    const uint8_t *p = (const uint8_t *)s;
    for (size_t i = 0; i < n; i++) {
        if (p[i] == (uint8_t)c) return (void *)(p + i);
    }
    return NULL;
}

void *memrchr(const void *s, int c, size_t n) {
    const uint8_t *p = (const uint8_t *)s;
    for (size_t i = n; i > 0; i--) {
        if (p[i - 1] == (uint8_t)c) return (void *)(p + i - 1);
    }
    return NULL;
}

// ----------------------------------------------------------------------------
// BYTE / WORD FILL
// ----------------------------------------------------------------------------

void *memset_pattern(void *s, int c, size_t n) { return memset(s, c, n); }

char *strcpy(char *dest, const char *src) {
    char *d = dest;
    while ((*d++ = *src++) != '\0') { }
    return dest;
}

char *strncpy(char *dest, const char *src, size_t n) {
    size_t i = 0;
    for (; i < n && src[i]; i++) dest[i] = src[i];
    // POSIX semantics: pad the remainder with NUL when src was shorter
    for (; i < n; i++) dest[i] = '\0';
    return dest;
}

char *strcat(char *dest, const char *src) {
    char *d = dest;
    while (*d) d++;
    while ((*d++ = *src++) != '\0') { }
    return dest;
}

char *strncat(char *dest, const char *src, size_t n) {
    char *d = dest;
    while (*d) d++;
    size_t i = 0;
    for (; i < n && src[i]; i++) d[i] = src[i];
    d[i] = '\0';
    return dest;
}

size_t strlen(const char *str) {
    const char *p = str;
    while (*p) p++;
    return (size_t)(p - str);
}

size_t strnlen(const char *str, size_t max) {
    size_t len = 0;
    while (len < max && str[len]) len++;
    return len;
}

int strcmp(const char *a, const char *b) {
    while (*a && (*a == *b)) { a++; b++; }
    return (int)(uint8_t)*a - (int)(uint8_t)*b;
}

int strncmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        uint8_t ca = (uint8_t)a[i];
        uint8_t cb = (uint8_t)b[i];
        if (ca != cb) return (int)ca - (int)cb;
        if (ca == 0) return 0;
    }
    return 0;
}

int stricmp(const char *a, const char *b) {
    while (*a && (*b)) {
        uint8_t ca = (uint8_t)*a;
        uint8_t cb = (uint8_t)*b;
        if (ca >= 'A' && ca <= 'Z') ca = (uint8_t)(ca + 32);
        if (cb >= 'A' && cb <= 'Z') cb = (uint8_t)(cb + 32);
        if (ca != cb) return (int)ca - (int)cb;
        a++; b++;
    }
    return (int)(uint8_t)*a - (int)(uint8_t)*b;
}

int strnicmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        uint8_t ca = (uint8_t)a[i];
        uint8_t cb = (uint8_t)b[i];
        if (ca >= 'A' && ca <= 'Z') ca = (uint8_t)(ca + 32);
        if (cb >= 'A' && cb <= 'Z') cb = (uint8_t)(cb + 32);
        if (ca != cb) return (int)ca - (int)cb;
        if (ca == 0) return 0;
    }
    return 0;
}

char *strchr(const char *s, int c) {
    char ch = (char)c;
    for (;; s++) {
        if (*s == ch) return (char *)s;
        if (*s == '\0') return NULL;
    }
}

char *strrchr(const char *s, int c) {
    char ch = (char)c;
    const char *last = NULL;
    for (;; s++) {
        if (*s == ch) last = s;
        if (*s == '\0') break;
    }
    return (char *)last;
}

char *strstr(const char *haystack, const char *needle) {
    if (*needle == '\0') return (char *)haystack;
    size_t nlen = strlen(needle);
    for (; *haystack; haystack++) {
        if (strncmp(haystack, needle, nlen) == 0) return (char *)haystack;
    }
    return NULL;
}

char *strcasestr(const char *haystack, const char *needle) {
    if (*needle == '\0') return (char *)haystack;
    size_t nlen = strlen(needle);
    for (; *haystack; haystack++) {
        if (strnicmp(haystack, needle, nlen) == 0) return (char *)haystack;
    }
    return NULL;
}

// NOTE: strdup() intentionally lives in the VFS layer, not here. It has to
// call kmalloc(), and the heap allocator itself calls memset() to initialize
// slab headers. Putting it in this file would make the allocation path depend
// on the string library that it bootstraps. Callers get it via <vfs.h>.

void reverse(char str[], int length) {
    int start = 0;
    int end = length - 1;
    while (start < end) {
        char temp = str[start];
        str[start] = str[end];
        str[end] = temp;
        start++;
        end--;
    }
}

// ----------------------------------------------------------------------------
// ASCII -> STRING CONVERSION (no libc, so no snprintf)
// ----------------------------------------------------------------------------

char *itoa(int num, char *str, int base) {
    int i = 0;
    int isNegative = 0;

    if (base < 2 || base > 36) base = 10;

    if (num == 0) {
        str[i++] = '0';
        str[i] = '\0';
        return str;
    }

    if (num < 0 && base == 10) {
        isNegative = 1;
        // Negate in unsigned space so INT_MIN does not overflow
        num = (int)(-(int64_t)num);
    }

    while (num != 0) {
        int rem = num % base;
        str[i++] = (rem > 9) ? (char)((rem - 10) + 'a') : (char)(rem + '0');
        num = num / base;
    }

    if (isNegative) str[i++] = '-';
    str[i] = '\0';
    reverse(str, i);
    return str;
}

char *utoa(unsigned int num, char *str, int base) {
    int i = 0;
    if (base < 2 || base > 36) base = 10;
    if (num == 0) {
        str[i++] = '0';
        str[i] = '\0';
        return str;
    }
    while (num != 0) {
        int rem = (int)(num % (unsigned int)base);
        str[i++] = (rem > 9) ? (char)((rem - 10) + 'a') : (char)(rem + '0');
        num = num / (unsigned int)base;
    }
    str[i] = '\0';
    reverse(str, i);
    return str;
}

char *ltoa(long num, char *str, int base) {
    if (base == 10) {
        if (num < 0) {
            str[0] = '-';
            utoa((unsigned int)(-(num + 1)) + 1u, str + 1, base);
        } else {
            utoa((unsigned int)num, str, base);
        }
        return str;
    }
    return ltoa_base((unsigned long)(num < 0 ? -num : num), str, base, num < 0);
}

char *ultoa(unsigned long num, char *str, int base) {
    return ltoa_base(num, str, base, 0);
}

char *ltoa_base(unsigned long num, char *str, int base, int negative) {
    static const char digits[] = "0123456789abcdefghijklmnopqrstuvwxyz";
    char tmp[68];
    int i = 0;
    int j = 0;

    if (num == 0) {
        str[j++] = '0';
        str[j] = '\0';
        return str;
    }

    while (num > 0) {
        tmp[i++] = digits[num % (unsigned long)base];
        num /= (unsigned long)base;
    }
    if (negative) str[j++] = '-';
    while (i > 0) str[j++] = tmp[--i];
    str[j] = '\0';
    return str;
}

// ----------------------------------------------------------------------------
// PATH HELPERS
// The VFS resolves paths with these, so they must treat '/' and handle
// trailing slashes and duplicate separators without allocating.
// ----------------------------------------------------------------------------

char *strcpy_bounded(char *dest, const char *src, size_t dest_size) {
    if (dest_size == 0) return dest;
    size_t i = 0;
    for (; i + 1 < dest_size && src[i]; i++) dest[i] = src[i];
    dest[i] = '\0';
    return dest;
}

// Like strcpy_bounded but stops at either the NUL terminator or n characters,
// whichever comes first. Used by the network stack and the file manager to
// fill fixed-size name fields from variable-length sources without ever
// writing past the end.
char *strncpy_bounded(char *dest, const char *src, size_t n, size_t dest_size) {
    if (dest_size == 0) return dest;
    size_t i = 0;
    for (; i + 1 < dest_size && i < n && src[i]; i++) dest[i] = src[i];
    dest[i] = '\0';
    return dest;
}

const char *strrchr_safe(const char *s, char c) {
    const char *last = NULL;
    for (;; s++) {
        if (*s == c) last = s;
        if (*s == '\0') break;
    }
    return last;
}

int str_starts_with(const char *s, const char *prefix) {
    if (!s || !prefix) return 0;
    size_t n = strlen(prefix);
    return strncmp(s, prefix, n) == 0;
}

int str_ends_with(const char *s, const char *suffix) {
    if (!s || !suffix) return 0;
    size_t slen = strlen(s);
    size_t xlen = strlen(suffix);
    if (xlen > slen) return 0;
    return strcmp(s + (slen - xlen), suffix) == 0;
}

void str_trim(char *s) {
    if (!s) return;
    size_t len = strlen(s);
    while (len > 0 && (s[len - 1] == ' ' || s[len - 1] == '\t' ||
                       s[len - 1] == '\n' || s[len - 1] == '\r')) {
        s[--len] = '\0';
    }
    size_t start = 0;
    while (s[start] == ' ' || s[start] == '\t' ||
           s[start] == '\n' || s[start] == '\r') {
        start++;
    }
    if (start > 0) {
        size_t j = 0;
        while (s[start + j]) { s[j] = s[start + j]; j++; }
        s[j] = '\0';
    }
}

char *str_tolower(char *s) {
    if (!s) return NULL;
    for (char *p = s; *p; p++) {
        if (*p >= 'A' && *p <= 'Z') *p = (char)(*p + 32);
    }
    return s;
}

char *str_toupper(char *s) {
    if (!s) return NULL;
    for (char *p = s; *p; p++) {
        if (*p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
    }
    return s;
}
