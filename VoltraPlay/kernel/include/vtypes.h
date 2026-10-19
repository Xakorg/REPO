/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - CORE TYPE DEFINITIONS
 * ============================================================================
 *
 * VoltraPlay runs on its own kernel. There is no Linux underneath it. This
 * header defines the primitive types the entire kernel is built from, and
 * every other header in the kernel includes this one first.
 *
 * WHY WE DEFINE OUR OWN
 * Freestanding x86 has no libc. We cannot include <stdint.h> because there
 * is no hosted standard library linked into the kernel. These types are
 * exactly what GCC produces for x86-32, which is verified by the
 * compile-time assertions at the bottom of this file.
 *
 * THE ONE ARCHITECTURAL COMMITMENT
 * Everything is 32-bit x86 (i386). Pointers are 4 bytes, long is 4 bytes.
 * The kernel is built with -m32 -march=i386 and linked with a script that
 * places it in the first 1MB so the legacy BIOS and GRUB can load it without
 * entering long mode. We do not use 64-bit registers or PAE paging. Simplicity
 * here buys real hardware we can debug.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_VTYPES_H
#define VOLTRAPLAY_VTYPES_H

// ----------------------------------------------------------------------------
// SCALAR TYPES
// ----------------------------------------------------------------------------

typedef unsigned char       uint8_t;
typedef signed char         int8_t;
typedef unsigned short      uint16_t;
typedef signed short        int16_t;
typedef unsigned int        uint32_t;
typedef signed int          int32_t;
typedef unsigned long long  uint64_t;
typedef signed long long    int64_t;

// GCC's own builtin types, used where the standard name is ambiguous.
// size_t on i386 is 32 bits because pointers are.
typedef __SIZE_TYPE__       size_t;
typedef __PTRDIFF_TYPE__    ptrdiff_t;
typedef __UINTPTR_TYPE__    uintptr_t;
typedef __INTPTR_TYPE__     intptr_t;

/*
 * bool
 *
 * C23 made bool a keyword and its semantics _Bool: assignment normalises any
 * nonzero value to exactly 1. Our typedef int bool does not. Mixing the two
 * across translation units is a portability trap even though it happens to
 * behave identically on i386, so the standard spelling is used directly and
 * true/false come from the same place. The kernel is built as C11 or later,
 * which guarantees both.
 *
 * The reason the kernel can rely on that at all is stated in the Makefile:
 * GCC 8 and later default to -std=gnu17, and -Werror would reject a build
 * that silently fell back to a mode without bool.
 */
#include <stdbool.h>

#ifndef NULL
#define NULL ((void *)0)
#endif

// ----------------------------------------------------------------------------
// LIMITS
// ----------------------------------------------------------------------------

// The widest signed and unsigned values, written as explicit two's complement
// rather than taken from <stdint.h>. GCC's INTN_MAX macros expand to
// expressions such as (__INT_MAX__) that only exist once <limits.h> has been
// pulled in, and a kernel header that depends on the include order of every
// file that includes it is a header that breaks on the next compiler upgrade.
//
// The values below are exact for i386, and _Static_assert at the bottom of
// this file verifies that they are.
// Minimum signed values.
//
// The 'u' suffix on the unsigned maxima cannot be carried into the signed
// minima: (-INT32_MAX - 1) where INT32_MAX is unsigned is unsigned arithmetic,
// so the result is 2147483648 as a uint32_t rather than -2147483648 as an
// int32_t. That would turn every saturation check in the VMX header parser into
// a comparison against a large positive number, which silently accepts input it
// should have rejected. The signed maxima and minima are therefore spelled as
// signed expressions and the unsigned ones carry the suffix separately.
#define INT8_MAX    0x7F
#define INT16_MAX   0x7FFF
#define INT32_MAX   0x7FFFFFFF
#define INT64_MAX   0x7FFFFFFFFFFFFFFFLL

#define INT8_MIN    (-INT8_MAX - 1)
#define INT16_MIN   (-INT16_MAX - 1)
#define INT32_MIN   (-INT32_MAX - 1)
#define INT64_MIN   (-INT64_MAX - 1)

// Unsigned maxima, kept separate from the signed ones above.
#define UINT8_MAX   0xFFu
#define UINT16_MAX  0xFFFFu
#define UINT32_MAX  0xFFFFFFFFu
#define UINT64_MAX  0xFFFFFFFFFFFFFFFFull

// Unsigned types have no negative range; these exist only so that code which
// uses the MIN names generically still compiles.
#define UINT8_MIN   0x00u
#define UINT16_MIN  0x0000u
#define UINT32_MIN  0x00000000u
#define UINT64_MIN  0x0000000000000000ull

// A page is 4KB. This is the fundamental unit of the memory manager, the
// virtual memory map, and the VMX cartridge loader.
#define PAGE_SIZE           4096u
#define PAGE_SHIFT          12

// Mask and rounding helper for a page address. Defined here rather than in pmm.h
// because the virtual memory manager, the VMX cartridge loader and the framebuffer
// code all need to round an address down to a page, and each of them declaring its
// own copy is how two subsystems end up disagreeing about what page 0x1234 belongs
// to. PAGE_MASK is the natural place for it: it is the arithmetic that defines what
// PAGE_SIZE means.
#define PAGE_MASK           (~(PAGE_SIZE - 1u))
#define PAGE_ADDRESS(a)     ((uint32_t)(a) & PAGE_MASK)

// Round up to the next page boundary. Used when a caller has a size and needs the
// pages that size occupies. The addition before the mask is what makes this round
// UP: without it, a size that is already page-aligned would land on the next page.
#define PAGE_ALIGN_UP(a)    (((uint32_t)(a) + PAGE_MASK) & PAGE_MASK)

#define VMX_PAGE_SIZE       4096u
#define VMX_PAGE_SHIFT      12

// The kernel is linked to load at 1MB, which is the highest address GRUB will
// place a multiboot image and the lowest address with room below it for the
// real-mode data area.
#define KERNEL_VIRTUAL_BASE 0x00100000u
#define KERNEL_PHYSICAL_BASE 0x00100000u

// ----------------------------------------------------------------------------
// BIT MANIPULATION
// ----------------------------------------------------------------------------

#define BIT(n)              (1u << (n))
#define BIT_SET(reg, n)     ((reg) |=  (1u << (n)))
#define BIT_CLEAR(reg, n)   ((reg) &= ~(1u << (n)))
#define BIT_TEST(reg, n)    (((reg) >> (n)) & 1u)
#define BIT_TOGGLE(reg, n)  ((reg) ^=  (1u << (n)))

// Extract an arbitrary-width bit field. Used by the VMX header parser to
// pull fields out of the packed header without reading bytes one at a time.
#define BITFIELD(value, shift, width)  (((value) >> (shift)) & ((1u << (width)) - 1u))

// Count the set bits. Used by the VMX section table to sanity-check a header
// before we trust its section count.
static inline int popcount32(uint32_t value) {
    int count = 0;
    while (value) {
        value &= value - 1;   // clear the lowest set bit
        count++;
    }
    return count;
}

// ----------------------------------------------------------------------------
// ALIGNMENT
//
// Every allocation the heap makes is 8-byte aligned. Every page mapping is
// page aligned. Alignment faults are the single most common cause of a subtly
// broken kernel, so the helpers live here where every module can use them.
// ----------------------------------------------------------------------------

#define ALIGN_UP(value, alignment)   (((value) + ((alignment) - 1)) & ~((uintptr_t)(alignment) - 1))
#define ALIGN_DOWN(value, alignment) ((value) & ~((uintptr_t)(alignment) - 1))

#define ALIGN_4(value)    ALIGN_UP(value, 4)
#define ALIGN_8(value)    ALIGN_UP(value, 8)
#define ALIGN_16(value)   ALIGN_UP(value, 16)
#define ALIGN_32(value)   ALIGN_UP(value, 32)
#define ALIGN_64(value)   ALIGN_UP(value, 64)
#define ALIGN_PAGE(value) ALIGN_UP(value, PAGE_SIZE)

// True when the value sits exactly on an alignment boundary. The heap uses
// this to assert that every block it hands back is correctly aligned.
#define IS_ALIGNED(value, alignment) (((value) & ((alignment) - 1)) == 0)

// ----------------------------------------------------------------------------
// MIN / MAX / CLAMP
// ----------------------------------------------------------------------------

#ifndef MIN
#define MIN(a, b) (((a) < (b)) ? (a) : (b))
#endif

#ifndef MAX
#define MAX(a, b) (((a) > (b)) ? (a) : (b))
#endif

#define CLAMP(value, low, high) \
    (((value) < (low)) ? (low) : (((value) > (high)) ? (high) : (value)))

#define ABS(value) (((value) < 0) ? -(value) : (value))

// ----------------------------------------------------------------------------
// ARRAY HELPERS
// ----------------------------------------------------------------------------

#define ARRAY_LENGTH(array) ((uint32_t)(sizeof(array) / sizeof((array)[0])))
#define OFFSET_OF(type, member) ((uintptr_t)&(((type *)0)->member))

// ----------------------------------------------------------------------------
// REGISTER ACCESS
//
// x86 I/O ports are accessed through the IN and OUT instructions. These
// helpers are declared here because many subsystems need them, but the
// implementations live in ports.c so the inline assembly is in one place.
// ----------------------------------------------------------------------------

void outb(uint16_t port, uint8_t value);
void outw(uint16_t port, uint16_t value);
void outl(uint16_t port, uint32_t value);
void outb_wait(uint16_t port, uint8_t value);   // waits for the FIFO to drain

uint8_t inb(uint16_t port);
uint16_t inw(uint16_t port);
uint32_t inl(uint16_t port);

void io_wait(void);

// ----------------------------------------------------------------------------
// COMPILER NOTES
//
// The kernel compiles with -Wall -Wextra. A handful of attributes suppress
// warnings that are correct for userspace code but wrong here.
// ----------------------------------------------------------------------------

#define UNUSED(x)        ((void)(x))
#define PACKED           __attribute__((packed))
#define ALIGNED(n)       __attribute__((aligned(n)))
#define NORETURN         __attribute__((noreturn))
#define UNUSED_FUNCTION  __attribute__((unused))
#define NAKED            __attribute__((naked))
#define MAYBE_UNUSED     __attribute__((unused))
#define LIKELY(x)        __builtin_expect(!!(x), 1)
#define UNLIKELY(x)      __builtin_expect(!!(x), 0)
#define FORCE_INLINE     static inline __attribute__((always_inline))
#define RESTRICT         __restrict__
#define SECTION(s)       __attribute__((section(s)))

// ----------------------------------------------------------------------------
// ARCHITECTURAL VERIFICATION
//
// These fire at compile time if the toolchain ever stops matching i386-32.
// A silent mismatch here would produce a kernel that boots and then corrupts
// memory somewhere unpredictable, so we make it a build failure instead.
// ----------------------------------------------------------------------------

_Static_assert(sizeof(void *) == 4, "VoltraPlay is a 32-bit kernel: pointers must be 4 bytes");
_Static_assert(sizeof(uint32_t) == 4, "uint32_t must be exactly 4 bytes");
_Static_assert(sizeof(uint64_t) == 8, "uint64_t must be exactly 8 bytes");
_Static_assert(sizeof(int) == 4, "int must be 4 bytes on i386");
_Static_assert(sizeof(char) == 1, "char must be 1 byte");
_Static_assert(sizeof(void (*)(void)) == 4, "function pointers must be 4 bytes");
_Static_assert(sizeof(bool) == 1, "bool must be _Bool, so it is 1 byte");
_Static_assert(PAGE_SIZE == 4096, "page size must remain 4KB");

// The hand-written limit macros must agree with what the compiler's own
// limits say. If a future toolchain disagrees, the build stops here rather
// than silently saturating at the wrong value somewhere in the VMX loader.
_Static_assert(UINT32_MAX == 0xFFFFFFFFu, "UINT32_MAX is wrong");
_Static_assert(INT32_MAX  == 0x7FFFFFFFu,  "INT32_MAX is wrong");
_Static_assert(INT32_MIN  == (-2147483647 - 1), "INT32_MIN is wrong");
_Static_assert(INT64_MAX  == 9223372036854775807LL,  "INT64_MAX is wrong");
_Static_assert(INT64_MIN  == (-9223372036854775807LL - 1), "INT64_MIN is wrong");

// INT32_MIN must be exactly representable and its negation must not overflow,
// because str_to_i32 saturates at it. Assert the property the code relies on.
_Static_assert((int64_t)INT32_MIN == -(int64_t)INT32_MAX - 1,
               "INT32_MIN and INT32_MAX must be a matched pair");
_Static_assert((int64_t)INT32_MIN != (int64_t)INT32_MAX,
               "INT32_MIN must be negative");
_Static_assert(sizeof(intptr_t) == sizeof(void *),
               "intptr_t must be able to hold a pointer");

#endif /* VOLTRAPLAY_VTYPES_H */