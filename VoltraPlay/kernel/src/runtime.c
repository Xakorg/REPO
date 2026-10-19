/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - COMPILER RUNTIME (32-bit i386)
 * ============================================================================
 *
 * A freestanding kernel has no C library and, on this build machine, no usable
 * libgcc: the only libgcc present is pe-x86-64 and cannot be linked into a
 * 32-bit image. GCC therefore emits calls to a small, well-defined set of
 * helper functions for operations the i386 has no single instruction for, and
 * this file provides them.
 *
 * WHAT GCC ACTUALLY ASKS FOR
 *
 * On i386 the hardware covers 8-, 16- and 32-bit arithmetic completely. What is
 * left over, and therefore what lives here, is:
 *
 *   __udivdi3      unsigned 64-bit division
 *   __umoddi3      unsigned 64-bit remainder
 *   __udivmoddi4   unsigned 64-bit division with a remainder out-parameter
 *   __divdi3       signed   64-bit division
 *   __moddi3       signed   64-bit remainder
 *   __divmoddi4    signed   64-bit division with a remainder out-parameter
 *   __ashldi3      64-bit left shift by a variable count
 *   __lshrdi3      64-bit logical right shift by a variable count
 *   __ashrdi3      64-bit arithmetic right shift by a variable count
 *
 * The shift helpers are needed because SHLD/SHRD take the count in CL but the
 * compiler will not synthesise the register dance around a random count for a
 * value that lives in a register pair. They are not needed for constant counts:
 * a shift by a literal is emitted inline, which is why this file never calls
 * itself for the shifts it performs internally.
 *
 * THE ONE RULE IN THIS FILE
 *
 * These functions must never use the operations they are implementing. A
 * __udivdi3 that computes a / b has not implemented division, it has asked the
 * compiler to call __udivdi3, and the result is a stack overflow at the first
 * 64-bit divide in the kernel. Every routine below is therefore written in
 * terms of 32-bit arithmetic and constant shifts only, both of which the i386
 * does natively.
 *
 * THE ALGORITHM
 *
 * Division is restoring binary long division, one bit per iteration, MSB first.
 * It processes the dividend by shifting it left and reading the bit that falls
 * out of the top, and shifts the quotient left in step, so no variable-length
 * 64-bit shift is ever required. It is O(64) per call, which is irrelevant for
 * a kernel that divides 64-bit numbers when formatting a log line and nowhere
 * else.
 *
 * The alternative - the classic "shift the divisor until it is just under the
 * dividend, then subtract" - is faster on average but needs the same variable
 * shift machinery and is harder to prove correct. Correct and slow beats clever
 * and wrong in a function that runs before the fault handler exists.
 * ============================================================================
 */

#include "vtypes.h"

// ----------------------------------------------------------------------------
// 32-BIT MULTIPLY TO A 64-BIT PRODUCT
//
// Not one of the helpers GCC asks for, but used internally by nothing here
// today. It is kept because a 32x32->64 multiply via the MULL instruction is
// exactly the kind of thing a future allocator or checksum will want, and
// writing it from C would trip the same recursion trap. Outputs are forced into
// EAX and EDX, which is where MULL puts them.
// ----------------------------------------------------------------------------

static inline uint64_t mul_u32_u32(uint32_t a, uint32_t b) {
    uint32_t low;
    uint32_t high;
    __asm__ ("mull %3"
             : "=a"(low), "=d"(high)
             : "a"(a), "rm"(b));
    return ((uint64_t)high << 32) | (uint64_t)low;
}

// Remove the C++ mangling expectation: this is C, and -fno-leading-underscore
// means the emitted symbol name is exactly what is written below.
#ifdef __cplusplus
extern "C" {
#endif

// ----------------------------------------------------------------------------
// UNSIGNED LONG DIVISION
// ----------------------------------------------------------------------------

/**
 * __udivmoddi4
 *
 * The single implementation every other division routine funnels through.
 * Returns the quotient and, when remainder is non-null, stores the remainder.
 *
 * Division by zero cannot be usefully defined, and returning a value rather
 * than trapping keeps a bad divisor from turning a log line into a triple
 * fault. Callers that can be reached from a cartridge are expected to validate
 * the divisor themselves; this is the last line of defence, not the first.
 */
uint64_t __udivmoddi4(uint64_t numerator, uint64_t denominator, uint64_t* remainder) {
    if (denominator == 0) {
        if (remainder != 0) {
            *remainder = numerator;
        }
        return 0;
    }

    if (numerator < denominator) {
        if (remainder != 0) {
            *remainder = numerator;
        }
        return 0;
    }

    uint64_t quotient = 0;
    uint64_t running  = 0;
    uint64_t dividend = numerator;

    // Sixty-four iterations, MSB first. Each iteration:
    //   1. shift the running remainder left and pull in the next dividend bit
    //   2. shift the quotient left to make room for the next quotient bit
    //   3. if the remainder now holds the divisor, subtract and record a 1
    //
    // (dividend >> 63) is a constant shift, and every other shift here has a
    // literal count, so GCC emits SHLD/SHRD inline and never calls __ashldi3 or
    // __lshrdi3 - which is what keeps this function from calling itself.
    for (int bit = 0; bit < 64; bit++) {
        running = (running << 1) | (dividend >> 63);
        dividend <<= 1;

        quotient <<= 1;

        if (running >= denominator) {
            running -= denominator;
            quotient |= 1u;
        }
    }

    if (remainder != 0) {
        *remainder = running;
    }
    return quotient;
}

uint64_t __udivdi3(uint64_t numerator, uint64_t denominator) {
    return __udivmoddi4(numerator, denominator, 0);
}

uint64_t __umoddi3(uint64_t numerator, uint64_t denominator) {
    uint64_t remainder = 0;
    (void)__udivmoddi4(numerator, denominator, &remainder);
    return remainder;
}

// ----------------------------------------------------------------------------
// SIGNED LONG DIVISION
//
// i386 has no 64-bit division instruction at all, signed or otherwise, so the
// signed path is the unsigned path on absolute values with the sign reapplied.
// C99 defines truncation toward zero, which is what the negate-both, divide,
// negate-if-the-signs-differed sequence produces.
// ----------------------------------------------------------------------------

int64_t __divmoddi4(int64_t numerator, int64_t denominator,
                    int64_t* remainder) {
    bool quotient_negative = false;
    bool remainder_negative = false;

    uint64_t u_numerator;
    if (numerator < 0) {
        u_numerator = (uint64_t)0 - (uint64_t)numerator;
        quotient_negative = true;
        remainder_negative = true;
    } else {
        u_numerator = (uint64_t)numerator;
    }

    uint64_t u_denominator;
    if (denominator < 0) {
        u_denominator = (uint64_t)0 - (uint64_t)denominator;
        quotient_negative = !quotient_negative;
    } else {
        u_denominator = (uint64_t)denominator;
    }

    uint64_t u_remainder = 0;
    uint64_t u_quotient = __udivmoddi4(u_numerator, u_denominator, &u_remainder);

    if (remainder != 0) {
        *remainder = remainder_negative ? -(int64_t)u_remainder : (int64_t)u_remainder;
    }
    return quotient_negative ? -(int64_t)u_quotient : (int64_t)u_quotient;
}

int64_t __divdi3(int64_t numerator, int64_t denominator) {
    return __divmoddi4(numerator, denominator, 0);
}

int64_t __moddi3(int64_t numerator, int64_t denominator) {
    int64_t remainder = 0;
    (void)__divmoddi4(numerator, denominator, &remainder);
    return remainder;
}

// ----------------------------------------------------------------------------
// VARIABLE-COUNT SHIFTS
//
// Each is the two-limb form of the operation. The count is masked to 0..63
// because x86 masks the count anyway and doing it here keeps the branches
// below from having to reason about counts of 64 and above.
//
// The 32-bit shifts inside (lo << count, hi >> (32 - count)) are single
// instructions. Only the 64-bit shifts have to be spelled out, and they are
// spelled out with constant counts so the compiler inlines them.
// ----------------------------------------------------------------------------

uint64_t __ashldi3(uint64_t value, int count) {
    count &= 63;
    if (count == 0) {
        return value;
    }

    const uint32_t high = (uint32_t)(value >> 32);
    const uint32_t low  = (uint32_t)value;

    if (count < 32) {
        const uint32_t new_high = (uint32_t)((high << count) | (low >> (32 - count)));
        const uint32_t new_low  = (uint32_t)(low << count);
        return ((uint64_t)new_high << 32) | (uint64_t)new_low;
    }

    const uint32_t new_high = (count == 32) ? low : (uint32_t)(low << (count - 32));
    return ((uint64_t)new_high << 32);
}

uint64_t __lshrdi3(uint64_t value, int count) {
    count &= 63;
    if (count == 0) {
        return value;
    }

    const uint32_t high = (uint32_t)(value >> 32);
    const uint32_t low  = (uint32_t)value;

    if (count < 32) {
        const uint32_t new_low  = (uint32_t)((low >> count) | (high << (32 - count)));
        const uint32_t new_high = (uint32_t)(high >> count);
        return ((uint64_t)new_high << 32) | (uint64_t)new_low;
    }

    const uint32_t new_low = (count == 32) ? high : (uint32_t)(high >> (count - 32));
    return (uint64_t)new_low;
}

int64_t __ashrdi3(int64_t value, int count) {
    count &= 63;
    if (count == 0) {
        return value;
    }

    const int32_t  high = (int32_t)((uint64_t)value >> 32);
    const uint32_t low  = (uint32_t)value;

    if (count < 32) {
        // The new high half is an arithmetic shift of the old high half, which
        // is a single SAR. The new low half takes the bits falling out of the
        // high half.
        const int32_t  new_high = (int32_t)(high >> count);
        const uint32_t new_low  = (uint32_t)((low >> count) | ((uint32_t)high << (32 - count)));
        return ((int64_t)new_high << 32) | (int64_t)new_low;
    }

    // Shifting by 32 or more fills the whole value with the sign bit of the
    // original high half. The low half is either the old high half verbatim
    // (exactly 32) or the old high half shifted further right.
    const int32_t  new_high = (int32_t)(high >> 31);
    const uint32_t new_low  = (count == 32) ? (uint32_t)high : (uint32_t)((uint32_t)high >> (count - 32));
    return ((int64_t)new_high << 32) | (int64_t)new_low;
}

#ifdef __cplusplus
}
#endif
