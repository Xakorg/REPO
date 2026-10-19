/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - GLOBAL DESCRIPTOR TABLE
 * ============================================================================
 *
 * On x86 the CPU does not know what "a code segment" is. Every memory access
 * carries a segment selector, and the GDT is the table that says what that
 * selector means. The kernel cannot run at all until a valid GDT is loaded.
 *
 * WHAT VOLTRAPLAY NEEDS IN ITS GDT
 *
 *   index 0  the null descriptor. Loading it into a segment register raises
 *            #GP. Its existence is a hardware safety net against a null
 *            pointer dereference turning into execution at address zero, and
 *            it is required to be present at index 0 by the architecture.
 *
 *   index 1  kernel code. Ring 0. Base 0, limit 4GB. This is the descriptor
 *            the boot assembly jumps into with `ljmp $0x08`.
 *
 *   index 2  kernel data. Ring 0. Base 0, limit 4GB. Cannot execute.
 *
 *   index 3  user code. Ring 3. Every game runs here. This is what makes the
 *            VMX sandbox meaningful: a game that writes to kernel memory
 *            takes a #GP instead of corrupting the machine.
 *
 *   index 4  user data. Ring 3. The stack a game runs on.
 *
 *   index 5  the TSS descriptor. Needed for the stack switch that happens on
 *            a ring 3 to ring 0 transition (interrupt, syscall, fault).
 *
 *   index 6  the TSS data segment. A 16-bit descriptor marking the TSS's own
 *            storage, so the CPU knows the TSS is not a normal segment.
 *
 * THE PRIVILEGE BOUNDARY
 * A descriptor's DPL (Descriptor Privilege Level) is how the CPU enforces the
 * kernel/user split in hardware. Ring 0 is kernel, ring 3 is user. Loading a
 * ring 0 selector while CPL is 3 raises #GP, and vice versa. That check is in
 * silicon, so it cannot be bypassed by a clever game, which is exactly why
 * VMX code runs in ring 3 and not in some software sandbox.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_GDT_H
#define VOLTRAPLAY_GDT_H

#include "vtypes.h"

// ----------------------------------------------------------------------------
// SELECTORS
//
// These are the values loaded into segment registers. Index goes in bits 3-15,
// TI (table indicator) in bit 2, and RPL (requested privilege level) in bits
// 0-1. TI=0 means GDT, which is all we use.
// ----------------------------------------------------------------------------

#define SEG_SELECTOR(index, rpl)   (uint16_t)(((index) << 3) | (rpl))
#define SEG_INDEX(selector)        (uint16_t)((selector) >> 3)
#define SEG_RPL(selector)          (uint16_t)((selector) & 3)

#define KERNEL_CODE_SEG 0x08u      // index 1, ring 0
#define KERNEL_DATA_SEG 0x10u      // index 2, ring 0
#define USER_CODE_SEG   0x1Bu      // index 3, ring 3
#define USER_DATA_SEG   0x23u      // index 4, ring 3
#define TSS_SEG         0x28u      // index 5, ring 0
#define TSS_DATA_SEG    0x30u      // index 6, ring 0

// A flat descriptor: base 0, limit 0xFFFFF with granularity set means the
// limit is in 4KB pages, so 0xFFFFF * 4096 = 4GB. This is how a 32-bit
// descriptor covers the whole address space without a real 64-bit descriptor
// format.
#define GDT_LIMIT  0x000FFFFFu
#define GDT_BASE   0x00000000u

// The TSS descriptor gets its own limit because the TSS is bounded by the
// architecture, not by the 4GB flat limit the ordinary segments use.
//
// Note that the granularity bit must NOT be set on a TSS descriptor: the CPU
// raises #GP when it loads a TSS whose descriptor has G clear, so the flags
// byte passed to gdt_set_gate for indices 5 and 6 is 0x00, unlike the 0xC0
// used for the code and data segments.
#define TSS_LIMIT 0x0000005Bu      // 92 bytes, the fixed part of a 32-bit TSS

#define GDT_ENTRY_COUNT 7

// ----------------------------------------------------------------------------
// GDT ENTRY ENCODING
//
// An 8-byte GDT entry packs four fields that do not align to byte boundaries:
//   63-48  base high 16 bits
//   47-16  the middle 32 bits of a 64-bit base (zero in 32-bit mode)
//   15-0   segment limit (low 16 bits)
//   15-8   flags and other attributes
//   7-0    base low 8 bits
//
// Packing this by hand in C rather than using an inline asm descriptor macro
// has one advantage worth the effort: it is testable. The pack/unpack
// functions below can be checked against known encodings, which an asm macro
// cannot.
// ----------------------------------------------------------------------------

#define GDT_ACCESS_BYTE(type, s, dcl, p, dpl, avl) \
    (uint8_t)(((type) << 4) | ((avl) << 2) | ((p) << 7) | (((dcl) & 2) << 5) | \
              (((dcl) & 1) << 6) | ((dpl) & 3) | (((s) & 1) << 6) | 0)

typedef struct {
    uint16_t limit_low;       // bits 0-15 of the segment limit
    uint16_t base_low;        // bits 0-15 of the base address
    uint8_t  base_middle;     // bits 16-23 of the base address
    uint8_t  access;          // type, S, DPL, P, and the AVL bit
    uint8_t  granularity_and_length;   // G, D/B, L, AVL, and limit high nibble
    uint8_t  base_high;       // bits 24-31 of the base address
} __attribute__((packed)) gdt_entry_t;

// Flags inside the granularity_and_length byte.
#define GDT_GRANULARITY_4K    0x80u   // scale the limit by 4096
#define GDT_32BIT             0x40u   // D/B: 32-bit default operand size
#define GDT_LIMIT_16BIT       0x00u   // L: 0 = 32-bit segment (we want 0)

// Access byte contents for the descriptors we actually use.
#define GDT_ACCESS_CODE_RW         0x9Au   // present, ring 0, code, readable
#define GDT_ACCESS_CODE_RW_R3      0xFAu   // present, ring 3, code, readable
#define GDT_ACCESS_DATA_RW         0x92u   // present, ring 0, data, writable
#define GDT_ACCESS_DATA_RW_R3      0xF2u   // present, ring 3, data, writable
#define GDT_ACCESS_TSS             0x89u   // present, ring 0, 64-bit TSS, available
#define GDT_ACCESS_TSS_BUSY        0x8Bu   // present, ring 0, 64-bit TSS, busy

// ----------------------------------------------------------------------------
// TASK STATE SEGMENT
//
// 104 bytes of hardware-defined structure. The CPU reads ESP0 and the stack
// segment when an interrupt moves CPL from 3 to 0, and reads I/O map offsets
// when it checks port permissions.
//
// The full struct is laid out here even though the kernel only fills the
// privilege fields for now. An under-sized TSS is one of the nastiest faults
// to diagnose: it works until an interrupt arrives from ring 3, then the CPU
// loads a garbage ESP0 and jumps to a garbage stack.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t prev_tss;        // 0x00: previous TSS during a nested task switch
    uint32_t esp0;            // 0x04: ring 0 stack pointer, loaded on 3->0
    uint32_t ss0;             // 0x08: ring 0 stack segment, loaded on 3->0
    uint32_t esp1;            // 0x0C: ring 1 stack (unused by VoltraPlay)
    uint32_t ss1;             // 0x10
    uint32_t esp2;            // 0x14: ring 2 stack (unused by VoltraPlay)
    uint32_t ss2;             // 0x18
    uint32_t cr3;             // 0x1C: page directory base
    uint32_t eip;             // 0x20
    uint32_t eflags;          // 0x24
    uint32_t eax, ecx, edx, ebx, esp, ebp, esi, edi;   // 0x28-0x47
    uint16_t es, cs, ss, ds, fs, gs;                    // 0x48-0x53
    uint16_t ldt;             // 0x54
    uint16_t trap;            // 0x56: bits 0-1 = T bit, bits 8-15 = I/O map base
    uint32_t iomap_base;      // 0x58: offset of the I/O permission bitmap
} __attribute__((packed)) tss_t;

// The fixed part of a 32-bit TSS is 92 bytes, ending at offset 0x5C.
//
// The arithmetic: ten 32-bit words up to eflags (40 bytes), eight saved
// general registers (32, total 72), six 16-bit segment registers (12, total
// 84), ldt and trap (4, total 88), and the I/O map base (4, total 92).
//
// This size is not negotiable. The CPU reads esp0 at offset 4 and the trap
// field at offset 86 on every single interrupt, and the GDT segment limit
// bounds those reads. A TSS declared larger than this has garbage above 92
// that the CPU is entitled to read; a TSS declared smaller raises #GP the
// first time an interrupt arrives from ring 3, which is a spectacularly
// confusing way to discover a struct declaration mistake.
_Static_assert(sizeof(tss_t) == 92, "The fixed part of a 32-bit TSS is 92 bytes");

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

// Build the GDT, install it, and reload every segment register. Called once
// from kmain, after the console exists so it can report failure.
void gdt_init(void);

// Return a pointer to the CPU's current TSS. The task subsystem writes esp0
// through this when a process is switched in.
tss_t* gdt_get_tss(void);

// Point the CPU's saved esp0/ss0 at a new kernel stack. Called on every
// context switch into a ring 3 process.
void gdt_set_kernel_stack(uint32_t esp0, uint16_t ss0);

// Ask the CPU where it thinks the GDT is, via SGDT, and compare against what we
// installed. Returns false if the CPU loaded something else, which means the
// flush did not take effect and every segment register points into a table we
// do not control.
bool gdt_verify(void);

// Print the decoded table. Only useful when the CPU refuses to load it, which
// is exactly when nothing else is working.
void gdt_dump(void);

// Raw accessors, exposed for the decoder above and for tests.
gdt_entry_t gdt_get_entry(uint32_t index);
void        gdt_set_entry(uint32_t index, gdt_entry_t entry);

// Defined in gdt_flush.s. There is no way to express "load the GDT and reload
// every segment register" in inline C: CS cannot be moved, only far-jumped to.
void gdt_flush(uint16_t code_selector, uint16_t data_selector);

// Load the TSS into the CPU with LTR. Separate from gdt_flush because LTR on an
// already-busy TSS raises #GP, so it must run exactly once, after the GDT is
// installed and before any interrupt can arrive from ring 3.
void tss_flush(void);

#endif /* VOLTRAPLAY_GDT_H */