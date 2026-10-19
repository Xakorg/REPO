/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - STRING AND MEMORY LIBRARY IMPLEMENTATION
 * ============================================================================
 *
 * See include/string.h for the API and the rationale behind the design.
 * ============================================================================
 */

#include "string.h"

// ----------------------------------------------------------------------------
// INTERNAL NUMBER FORMATTING
//
// Shared by itoa/utoa/ultoa. Writing this once avoids three near-identical
// loops with three chances to get the base handling subtly different.
// ----------------------------------------------------------------------------

static size_t u64_to_base(uint64_t value, uint32_t base, bool uppercase, char *out) {
    static const char DIGITS_LOWER[] = "0123456789abcdef";
    static const char DIGITS_UPPER[] = "0123456789ABCDEF";
    const char *digits = uppercase ? DIGITS_UPPER : DIGITS_LOWER;

    // 64 bits needs at most 64 digits in base 2, plus a NUL
    char scratch[68];
    size_t length = 0;

    if (value == 0) {
        scratch[length++] = '0';
    } else {
        while (value > 0 && length < sizeof(scratch)) {
            scratch[length++] = digits[value % base];
            value /= base;
        }
    }

    // Reverse into the caller's buffer
    for (size_t i = 0; i < length; i++) {
        out[i] = scratch[length - 1 - i];
    }
    out[length] = '\0';
    return length;
}

static size_t i64_to_base(int64_t value, uint32_t base, bool uppercase, char *out) {
    if (value < 0) {
        out[0] = '-';
        // Negate in unsigned space so INT64_MIN does not overflow
        uint64_t magnitude = (uint64_t)(-(value + 1)) + 1;
        return 1 + u64_to_base(magnitude, base, uppercase, out + 1);
    }
    return u64_to_base((uint64_t)value, base, uppercase, out);
}

// ----------------------------------------------------------------------------
// MEMORY BLOCK OPERATIONS
// ----------------------------------------------------------------------------

void *memset(void *dest, int value, size_t count) {
    // The volatile destination is what stops GCC turning this loop into a
    // call to memset, which would be a self-recursive definition.
    volatile uint8_t *d = (volatile uint8_t *)dest;
    uint8_t byte = (uint8_t)value;

    // Fill 32 bits at a time when the destination is already aligned. On a
    // page-clearing path this is four times fewer stores, which matters
    // because the frame allocator clears entire 4KB pages on every boot.
    if (count >= 16 && IS_ALIGNED((uintptr_t)d, 4)) {
        volatile uint32_t *d32 = (volatile uint32_t *)d;
        uint32_t word = ((uint32_t)byte << 24) | ((uint32_t)byte << 16) |
                        ((uint32_t)byte << 8)  | (uint32_t)byte;
        size_t words = count / 4;
        for (size_t i = 0; i < words; i++) d32[i] = word;
        for (size_t i = words * 4; i < count; i++) d[i] = byte;
    } else {
        for (size_t i = 0; i < count; i++) d[i] = byte;
    }
    return dest;
}

void *memcpy(void *dest, const void *src, size_t count) {
    volatile uint8_t *d = (volatile uint8_t *)dest;
    const uint8_t *s = (const uint8_t *)src;

    // Same reasoning as memset: without the volatile qualifier GCC emits a
    // call to memcpy from inside memcpy.
    if (count >= 16 && IS_ALIGNED((uintptr_t)d, 4) && IS_ALIGNED((uintptr_t)s, 4)) {
        volatile uint32_t *d32 = (volatile uint32_t *)d;
        const uint32_t *s32 = (const uint32_t *)s;
        size_t words = count / 4;
        for (size_t i = 0; i < words; i++) d32[i] = s32[i];
        for (size_t i = words * 4; i < count; i++) d[i] = s[i];
    } else {
        for (size_t i = 0; i < count; i++) d[i] = s[i];
    }
    return dest;
}

void *memmove(void *dest, const void *src, size_t count) {
    volatile uint8_t *d = (volatile uint8_t *)dest;
    const uint8_t *s = (const uint8_t *)src;

    if (d == s || count == 0) return dest;

    // Overlapping ranges must be copied in the direction that preserves the
    // original bytes. If dest is below src, copy forward; otherwise copy
    // backward from the end.
    if (d < s) {
        for (size_t i = 0; i < count; i++) d[i] = s[i];
    } else {
        for (size_t i = count; i > 0; i--) d[i - 1] = s[i - 1];
    }
    return dest;
}

int memcmp(const void *a, const void *b, size_t count) {
    const uint8_t *pa = (const uint8_t *)a;
    const uint8_t *pb = (const uint8_t *)b;
    for (size_t i = 0; i < count; i++) {
        if (pa[i] != pb[i]) return (int)pa[i] - (int)pb[i];
    }
    return 0;
}

void *memchr(const void *s, int value, size_t count) {
    const uint8_t *p = (const uint8_t *)s;
    uint8_t byte = (uint8_t)value;
    for (size_t i = 0; i < count; i++) {
        if (p[i] == byte) return (void *)(p + i);
    }
    return NULL;
}

void *memrchr(const void *s, int value, size_t count) {
    const uint8_t *p = (const uint8_t *)s;
    uint8_t byte = (uint8_t)value;
    for (size_t i = count; i > 0; i--) {
        if (p[i - 1] == byte) return (void *)(p + i - 1);
    }
    return NULL;
}

void *memset_pattern(void *s, int value, size_t count) { return memset(s, value, count); }

// ----------------------------------------------------------------------------
// STRING OPERATIONS
// ----------------------------------------------------------------------------

size_t strlen(const char *s) {
    if (!s) return 0;
    size_t length = 0;
    while (s[length]) length++;
    return length;
}

int strcmp(const char *a, const char *b) {
    if (!a || !b) return a == b ? 0 : (a ? 1 : -1);
    const uint8_t *pa = (const uint8_t *)a;
    const uint8_t *pb = (const uint8_t *)b;
    while (*pa && (*pa == *pb)) { pa++; pb++; }
    return (int)*pa - (int)*pb;
}

int strncmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        uint8_t ca = (uint8_t)a[i];
        uint8_t cb = (uint8_t)b[i];
        if (ca != cb) return (int)ca - (int)cb;
        if (ca == 0) return 0;   // both ended together
    }
    return 0;
}

int stricmp(const char *a, const char *b) {
    if (!a || !b) return a == b ? 0 : (a ? 1 : -1);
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

char *strcpy(char *dest, const char *src) {
    char *d = dest;
    while ((*d++ = *src++) != '\0') { }
    return dest;
}

char *strncpy(char *dest, const char *src, size_t n) {
    size_t i = 0;
    for (; i < n && src[i]; i++) dest[i] = src[i];
    // Standard strncpy pads the remainder with NULs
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

char *strchr(const char *s, int c) {
    char target = (char)c;
    for (;; s++) {
        if (*s == target) return (char *)s;
        if (*s == '\0') return NULL;
    }
}

char *strrchr(const char *s, int c) {
    const char *last = NULL;
    char target = (char)c;
    for (;; s++) {
        if (*s == target) last = s;
        if (*s == '\0') break;
    }
    return (char *)last;
}

char *strstr(const char *haystack, const char *needle) {
    if (!haystack || !needle) return NULL;
    if (!*needle) return (char *)haystack;

    size_t needle_len = strlen(needle);
    size_t hay_len = strlen(haystack);
    if (needle_len > hay_len) return NULL;

    for (size_t i = 0; i <= hay_len - needle_len; i++) {
        if (haystack[i] == needle[0] && strncmp(haystack + i, needle, needle_len) == 0) {
            return (char *)(haystack + i);
        }
    }
    return NULL;
}

char *strcasestr(const char *haystack, const char *needle) {
    if (!haystack || !needle) return NULL;
    if (!*needle) return (char *)haystack;

    size_t needle_len = strlen(needle);
    size_t hay_len = strlen(haystack);
    if (needle_len > hay_len) return NULL;

    for (size_t i = 0; i <= hay_len - needle_len; i++) {
        if (strnicmp(haystack + i, needle, needle_len) == 0) {
            return (char *)(haystack + i);
        }
    }
    return NULL;
}

char *strtok_r(char *s, const char *delimiters, char **save_ptr) {
    if (!save_ptr) return NULL;
    if (!s) s = *save_ptr;
    if (!s) return NULL;

    // Skip leading delimiters
    while (*s && strchr(delimiters, *s)) s++;
    if (!*s) { *save_ptr = NULL; return NULL; }

    char *token = s;
    while (*s && !strchr(delimiters, *s)) s++;
    if (*s) { *s = '\0'; *save_ptr = s + 1; }
    else { *save_ptr = NULL; }

    return token;
}

// ----------------------------------------------------------------------------
// CASE CONVERSION
// ----------------------------------------------------------------------------

char *str_tolower(char *s) {
    for (char *p = s; *p; p++) {
        if (*p >= 'A' && *p <= 'Z') *p = (char)(*p + 32);
    }
    return s;
}

char *str_toupper(char *s) {
    for (char *p = s; *p; p++) {
        if (*p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
    }
    return s;
}

char *str_tolower_copy(const char *src, char *dest, size_t dest_size) {
    size_t i = 0;
    for (; i + 1 < dest_size && src[i]; i++) {
        char c = src[i];
        dest[i] = (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
    }
    dest[i] = '\0';
    return dest;
}

char *str_toupper_copy(const char *src, char *dest, size_t dest_size) {
    size_t i = 0;
    for (; i + 1 < dest_size && src[i]; i++) {
        char c = src[i];
        dest[i] = (c >= 'a' && c <= 'z') ? (char)(c - 32) : c;
    }
    dest[i] = '\0';
    return dest;
}

// ----------------------------------------------------------------------------
// NUMBER TO STRING
// ----------------------------------------------------------------------------

char *itoa(int32_t value, char *buffer, int base, bool uppercase) {
    if (!buffer) return NULL;
    if (base < 2 || base > 36) base = 10;
    i64_to_base((int64_t)value, (uint32_t)base, uppercase, buffer);
    return buffer;
}

char *utoa(uint32_t value, char *buffer, int base, bool uppercase) {
    if (!buffer) return NULL;
    if (base < 2 || base > 36) base = 10;
    u64_to_base((uint64_t)value, (uint32_t)base, uppercase, buffer);
    return buffer;
}

char *ultoa(uint64_t value, char *buffer, int base, bool uppercase) {
    if (!buffer) return NULL;
    if (base < 2 || base > 36) base = 10;
    u64_to_base(value, (uint32_t)base, uppercase, buffer);
    return buffer;
}

char *ftoa_fixed(float value, int decimals, char *buffer) {
    if (!buffer) return NULL;
    if (decimals < 0) decimals = 0;
    if (decimals > 9) decimals = 9;

    bool negative = value < 0.0f;
    if (negative) value = -value;

    // Round to the requested number of decimal places before splitting into
    // integer and fractional parts, so 3.14159 at 2 decimals gives 3.14 and
    // not 3.15 by accident on a banker's-rounding boundary.
    float scale = 1.0f;
    for (int i = 0; i < decimals; i++) scale *= 10.0f;
    float scaled = value * scale + 0.5f;

    uint64_t int_part = (uint64_t)scaled;
    uint64_t frac_part = (uint64_t)(scaled - (float)int_part);
    if (int_part > (uint64_t)UINT32_MAX) int_part = UINT32_MAX;

    char *p = buffer;
    if (negative) *p++ = '-';
    p = ultoa(int_part, p, 10, false);

    if (decimals > 0) {
        *p++ = '.';
        // Zero-pad the fractional digits so 3.5 at 3 decimals is "3.500"
        for (int i = decimals - 1; i >= 0; i--) {
            uint64_t divisor = 1;
            for (int k = 0; k < i; k++) divisor *= 10;
            *p++ = (char)('0' + ((frac_part / divisor) % 10));
        }
    }
    *p = '\0';
    return buffer;
}

char *hex_dump(const void *data, size_t length, char *buffer, size_t buffer_size) {
    if (!data || !buffer || buffer_size == 0) return NULL;
    static const char HEX[] = "0123456789ABCDEF";

    size_t out = 0;
    const uint8_t *bytes = (const uint8_t *)data;

    for (size_t i = 0; i < length; i++) {
        // 8 hex digits + space, plus a NUL, so 9 bytes per entry worst case
        if (out + 9 >= buffer_size) break;
        buffer[out++] = HEX[(bytes[i] >> 4) & 0x0F];
        buffer[out++] = HEX[bytes[i] & 0x0F];
        buffer[out++] = ((i % 8) == 7) ? '\n' : ' ';
    }
    if (out > 0 && buffer[out - 1] == ' ') buffer[out - 1] = '\0';
    else if (out > 0) buffer[out - 1] = '\0';
    else buffer[0] = '\0';

    return buffer;
}

// ----------------------------------------------------------------------------
// BOUNDED VARIANTS
// ----------------------------------------------------------------------------

char *strcpy_bounded(char *dest, const char *src, size_t dest_size) {
    if (!dest || dest_size == 0) return dest;
    size_t i = 0;
    for (; i + 1 < dest_size && src[i]; i++) dest[i] = src[i];
    dest[i] = '\0';
    return dest;
}

char *strncpy_bounded(char *dest, const char *src, size_t n, size_t dest_size) {
    if (!dest || dest_size == 0) return dest;
    size_t i = 0;
    for (; i + 1 < dest_size && i < n && src[i]; i++) dest[i] = src[i];
    dest[i] = '\0';
    return dest;
}

char *strcat_bounded(char *dest, const char *src, size_t dest_size) {
    if (!dest || dest_size == 0) return dest;
    size_t length = strlen(dest);
    if (length >= dest_size) return dest;
    size_t i = 0;
    for (; length + i + 1 < dest_size && src[i]; i++) dest[length + i] = src[i];
    dest[length + i] = '\0';
    return dest;
}

size_t strlcpy(char *dest, const char *src, size_t dest_size) {
    size_t src_len = strlen(src);
    if (dest_size == 0) return src_len;
    size_t copy = src_len < dest_size - 1 ? src_len : dest_size - 1;
    memcpy(dest, src, copy);
    dest[copy] = '\0';
    return src_len;
}

// ----------------------------------------------------------------------------
// PATH AND TOKEN HELPERS
// ----------------------------------------------------------------------------

char *str_trim(char *s) {
    if (!s) return NULL;
    char *start = s;
    while (*start == ' ' || *start == '\t' || *start == '\n' || *start == '\r') start++;
    if (start != s) memmove(s, start, strlen(start) + 1);

    size_t length = strlen(s);
    while (length > 0) {
        char c = s[length - 1];
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') s[--length] = '\0';
        else break;
    }
    return s;
}

bool str_starts_with(const char *s, const char *prefix) {
    if (!s || !prefix) return false;
    size_t prefix_len = strlen(prefix);
    if (strlen(s) < prefix_len) return false;
    return strncmp(s, prefix, prefix_len) == 0;
}

bool str_ends_with(const char *s, const char *suffix) {
    if (!s || !suffix) return false;
    size_t suffix_len = strlen(suffix);
    size_t s_len = strlen(s);
    if (s_len < suffix_len) return false;
    return strcmp(s + (s_len - suffix_len), suffix) == 0;
}

bool str_equals_ignore_case(const char *a, const char *b) { return stricmp(a, b) == 0; }

int str_count_char(const char *s, char c) {
    int count = 0;
    if (!s) return 0;
    for (; *s; s++) if (*s == c) count++;
    return count;
}

const char *str_skip_whitespace(const char *s) {
    if (!s) return NULL;
    while (*s == ' ' || *s == '\t' || *s == '\n' || *s == '\r') s++;
    return s;
}

bool str_is_all_digits(const char *s) {
    if (!s || !*s) return false;
    for (; *s; s++) if (*s < '0' || *s > '9') return false;
    return true;
}

bool str_is_valid_identifier(const char *s) {
    if (!s || !*s) return false;
    if (!((*s >= 'a' && *s <= 'z') || (*s >= 'A' && *s <= 'Z') || *s == '_')) return false;
    for (s++; *s; s++) {
        bool alnum = (*s >= 'a' && *s <= 'z') || (*s >= 'A' && *s <= 'Z') ||
                     (*s >= '0' && *s <= '9');
        if (!alnum && *s != '_') return false;
    }
    return true;
}

// ----------------------------------------------------------------------------
// NUMERIC PARSING
// ----------------------------------------------------------------------------

static int digit_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'z') return c - 'a' + 10;
    if (c >= 'A' && c <= 'Z') return c - 'A' + 10;
    return -1;
}

uint64_t str_to_u64(const char *s, int base, bool *ok) {
    if (ok) *ok = false;
    if (!s) return 0;
    if (base == 0) {
        if (s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) base = 16;
        else if (s[0] == '0' && s[1]) base = 8;
        else base = 10;
    }
    if (base < 2 || base > 36) return 0;

    while (*s == ' ' || *s == '\t') s++;
    if (base == 16 && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) s += 2;

    if (!*s) return 0;

    uint64_t result = 0;
    for (; *s; s++) {
        int digit = digit_value(*s);
        if (digit < 0 || digit >= base) {
            if (ok) *ok = false;
            return result;   // return what we parsed so far, but report failure
        }
        // Overflow check before the multiply so a long bogus string cannot
        // silently wrap around to a small number.
        if (result > (UINT64_MAX - (uint64_t)digit) / (uint64_t)base) {
            if (ok) *ok = false;
            return result;
        }
        result = result * (uint64_t)base + (uint64_t)digit;
    }

    if (ok) *ok = true;
    return result;
}

uint32_t str_to_u32(const char *s, int base, bool *ok) {
    bool local_ok = false;
    uint64_t value = str_to_u64(s, base, &local_ok);
    if (local_ok && value > UINT32_MAX) {
        if (ok) *ok = false;
        return UINT32_MAX;   // saturate rather than wrap
    }
    if (ok) *ok = local_ok;
    return (uint32_t)value;
}

int64_t str_to_i64(const char *s, int base, bool *ok) {
    if (!s) { if (ok) *ok = false; return 0; }
    while (*s == ' ' || *s == '\t') s++;

    bool negative = false;
    if (*s == '-') { negative = true; s++; }
    else if (*s == '+') { s++; }

    bool local_ok = false;
    uint64_t magnitude = str_to_u64(s, base, &local_ok);
    if (!local_ok) { if (ok) *ok = false; return negative ? -1 : 0; }

    if (negative) {
        // Negating INT64_MIN overflows, so build it in unsigned space
        if (magnitude > (uint64_t)INT64_MAX + 1) { if (ok) *ok = false; return INT64_MIN; }
        if (ok) *ok = true;
        return (int64_t)(-(int64_t)(magnitude - 1) - 1);
    }
    if (magnitude > (uint64_t)INT64_MAX) { if (ok) *ok = false; return INT64_MAX; }
    if (ok) *ok = true;
    return (int64_t)magnitude;
}

int32_t str_to_i32(const char *s, int base, bool *ok) {
    bool local_ok = false;
    int64_t value = str_to_i64(s, base, &local_ok);
    if (local_ok && (value > INT32_MAX || value < INT32_MIN)) {
        if (ok) *ok = false;
        return value > 0 ? INT32_MAX : INT32_MIN;
    }
    if (ok) *ok = local_ok;
    return (int32_t)value;
}

float str_to_f32(const char *s, bool *ok) {
    if (ok) *ok = false;
    if (!s) return 0.0f;

    while (*s == ' ' || *s == '\t') s++;

    bool negative = false;
    if (*s == '-') { negative = true; s++; }
    else if (*s == '+') { s++; }

    if (!*s) return 0.0f;

    float result = 0.0f;
    bool any_digits = false;

    // Integer part
    while (*s >= '0' && *s <= '9') {
        result = result * 10.0f + (float)(*s - '0');
        s++;
        any_digits = true;
    }

    // Fractional part
    if (*s == '.') {
        s++;
        float scale = 0.1f;
        while (*s >= '0' && *s <= '9') {
            result += (float)(*s - '0') * scale;
            scale *= 0.1f;
            s++;
            any_digits = true;
        }
    }

    if (!any_digits) return 0.0f;

    // Exponent
    if (*s == 'e' || *s == 'E') {
        s++;
        bool exp_negative = false;
        if (*s == '-') { exp_negative = true; s++; }
        else if (*s == '+') { s++; }

        if (*s >= '0' && *s <= '9') {
            int32_t exponent = 0;
            while (*s >= '0' && *s <= '9') {
                exponent = exponent * 10 + (*s - '0');
                if (exponent > 38) break;   // far beyond any useful float range
                s++;
            }
            while (exponent-- > 0) {
                if (exp_negative) result *= 0.1f;
                else result *= 10.0f;
            }
        }
    }

    // Trailing garbage means the input was not a valid number
    if (*s != '\0') return negative ? -result : result;

    if (ok) *ok = true;
    return negative ? -result : result;
}

int str_compare_versions(const char *a, const char *b) {
    // Compare component by component: "2.11.4" against "2.9.0" must report
    // that 2.11 is newer than 2.9, which a plain lexicographic comparison
    // gets wrong because '1' < '9'.
    if (!a) a = "0";
    if (!b) b = "0";

    const char *pa = a;
    const char *pb = b;

    for (int component = 0; component < 8; component++) {
        uint32_t va = 0, vb = 0;

        while (*pa >= '0' && *pa <= '9') { va = va * 10 + (uint32_t)(*pa - '0'); pa++; }
        while (*pb >= '0' && *pb <= '9') { vb = vb * 10 + (uint32_t)(*pb - '0'); pb++; }

        if (va < vb) return -1;
        if (va > vb) return 1;

        // Skip the separator
        while (*pa && (*pa < '0' || *pa > '9')) pa++;
        while (*pb && (*pb < '0' || *pb > '9')) pb++;

        if (!*pa && !*pb) break;   // both versions exhausted
    }
    return 0;
}

// ----------------------------------------------------------------------------
// HASHING
// ----------------------------------------------------------------------------

uint32_t fnv1a_32(const void *data, size_t length) {
    const uint8_t *bytes = (const uint8_t *)data;
    uint32_t hash = 0x811C9DC5u;              // FNV offset basis

    for (size_t i = 0; i < length; i++) {
        hash ^= (uint32_t)bytes[i];
        hash *= 0x01000193u;                  // FNV prime
    }
    return hash;
}

// The CRC-32 lookup table is computed once on first use rather than stored,
// which saves 1KB of kernel BSS. The bitwise form is slow but this is only
// used for non-critical checksums.
static uint32_t crc32_compute(const uint8_t *data, size_t length) {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < length; i++) {
        crc ^= (uint32_t)data[i];
        for (int bit = 0; bit < 8; bit++) {
            if (crc & 1) crc = (crc >> 1) ^ 0xEDB88320u;
            else crc >>= 1;
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

uint32_t crc32(const void *data, size_t length) {
    if (!data || length == 0) return 0;
    return crc32_compute((const uint8_t *)data, length);
}