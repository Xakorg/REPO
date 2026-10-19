/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - GLOBAL DESCRIPTOR TABLE IMPLEMENTATION
 * ============================================================================
 */

#include "gdt.h"
#include "vga.h"
#include "string.h"

// ----------------------------------------------------------------------------
// TABLE STORAGE
//
// The GDT must be aligned to 8 bytes because the CPU's LGDT instruction
// asserts that. A misaligned GDT raises #GP before the first C statement runs.
// ----------------------------------------------------------------------------

static gdt_entry_t gdt[GDT_ENTRY_COUNT] ALIGNED(8);
static tss_t       task_state_segment ALIGNED(4);

// The 6-byte shape LGDT and SGDT operate on: a 16-bit limit followed by a
// 32-bit base, with no padding anywhere.
//
// Declared as a struct rather than six separate bytes so that C fills it in the
// right order without four shifts and masks, and so the layout can be asserted
// instead of assumed. A "6-byte" struct without PACKED would be 8 bytes and the
// base would land at offset 4 rather than 2, which makes LGDT read the limit's
// padding as the low half of the address.
typedef struct PACKED {
    uint16_t limit;
    uint32_t base;
} gdt_pseudo_descriptor_t;

_Static_assert(sizeof(gdt_pseudo_descriptor_t) == 6,
               "LGDT and SGDT take a 6-byte pseudo-descriptor with no padding");

// Not static: gdt_flush.s loads this symbol with LGDT, so it has to be visible
// at link time.
gdt_pseudo_descriptor_t gdt_descriptor ALIGNED(8);

// ----------------------------------------------------------------------------
// ENCODING
//
// gdt_set_gate writes the 8-byte encoding by hand rather than using an
// inline-asm descriptor macro. The reason is testability: this function can
// be checked against the encodings in the Intel manual, and a wrong descriptor
// is the kind of bug that produces a machine that triple-faults with no
// message at all.
// ----------------------------------------------------------------------------

static void gdt_set_gate(uint32_t index, uint32_t base, uint32_t limit,
                         uint8_t access, uint8_t flags) {
    if (index >= GDT_ENTRY_COUNT) {
        panic("GDT: index %u is out of range (max %u)", index, GDT_ENTRY_COUNT - 1);
    }

    gdt_entry_t* entry = &gdt[index];

    entry->limit_low         = (uint16_t)(limit & 0xFFFF);
    entry->base_low          = (uint16_t)(base & 0xFFFF);
    entry->base_middle       = (uint8_t)((base >> 16) & 0xFF);
    entry->access            = access;
    // The limit's top four bits live in the low nibble of this byte, above
    // the granularity and default-operand-size flags. Getting the shift
    // wrong here produces a segment that is 16x too short, which usually
    // still works for small structures and then corrupts a large one.
    entry->granularity_and_length = (uint8_t)((limit >> 16) & 0x0F) | flags;
    entry->base_high         = (uint8_t)((base >> 24) & 0xFF);
}

gdt_entry_t gdt_get_entry(uint32_t index) {
    if (index >= GDT_ENTRY_COUNT) {
        gdt_entry_t empty;
        memset(&empty, 0, sizeof(empty));
        return empty;
    }
    return gdt[index];
}

void gdt_set_entry(uint32_t index, gdt_entry_t entry) {
    if (index >= GDT_ENTRY_COUNT) return;
    gdt[index] = entry;
}

// ----------------------------------------------------------------------------
// DECODING
//
// Used by gdt_dump. When the CPU refuses to load a GDT the console is the only
// diagnostic channel available, so being able to print the raw entries is the
// difference between a fixable bug and an afternoon of guessing.
// ----------------------------------------------------------------------------

static const char* access_type_name(uint8_t access) {
    // Bits 3-0 of the access byte are the type, but in the reversed order the
    // hardware manual prints them. Extract explicitly rather than indexing a
    // table with the whole byte.
    uint8_t type = (uint8_t)(access & 0x0F);
    switch (type) {
        case 0x0: return "data, read/write, accessed";
        case 0x1: return "data, read/write, expanding down";
        case 0x2: return "data, read-only, accessed";
        case 0x3: return "data, read-only, expanding down";
        case 0x4: return "data, read/write, not accessed";
        case 0x5: return "data, read/write, expanding down, unaccessed";
        case 0x6: return "data, read-only, not accessed";
        case 0x7: return "data, read-only, expanding down, unaccessed";
        case 0x8: return "undefined";
        case 0x9: return "code, read/execute, accessed";
        case 0xA: return "code, read/execute, conforming";
        case 0xB: return "code, read/execute, conforming, accessed";
        case 0xC: return "code, read/execute, unaccessed";
        case 0xD: return "code, read/execute, conforming, unaccessed";
        case 0xE: return "code, read-only, conforming";
        case 0xF: return "code, read-only, conforming, accessed";
        default:  return "invalid";
    }
}

static const char* s_flag_name(uint8_t access) {
    return (access & 0x10) ? "code/data (S=1)" : "system (S=0)";
}

static const char* ring_name(uint8_t access) {
    switch (access & 0x03) {
        case 0: return "ring 0 (kernel)";
        case 1: return "ring 1";
        case 2: return "ring 2";
        case 3: return "ring 3 (user)";
        default: return "invalid";
    }
}

// ----------------------------------------------------------------------------
// TSS
// ----------------------------------------------------------------------------

static void tss_init(void) {
    memset(&task_state_segment, 0, sizeof(task_state_segment));

    // ss0 is the ring 0 stack segment. It must be the kernel data selector:
    // the CPU loads it verbatim when an interrupt arrives from ring 3, so a
    // user selector here would itself fault.
    task_state_segment.ss0 = KERNEL_DATA_SEG;

    // esp0 is filled in by gdt_set_kernel_stack once the boot stack is
    // established. Leaving it zero means an interrupt from ring 3 before the
    // first task switch would load ESP=0 and immediately fault, which is a
    // safe failure: it traps instead of corrupting memory.

    // No I/O permission bitmap is provided. Setting the I/O map base equal to the
    // TSS limit means the bitmap starts immediately after the fixed part, at
    // offset 92, and the CPU treats every bit past the end of the segment as a
    // denial. The practical effect is that ring 3 code cannot touch a single
    // port, which is exactly right: a game reaches hardware through the
    // syscall gate, never by writing an I/O port directly.
    //
    // There is a deliberate consequence here. Even the kernel must not reach
    // ports directly while ring 3 code can run, because the CPU checks the
    // bitmap against the *current* privilege level, so a kernel OUT instruction
    // executed on a ring 3 stack would also fault. The kernel therefore masks
    // interrupts and drops to ring 0 before touching hardware, which is what
    // the device drivers do.
    task_state_segment.iomap_base = TSS_LIMIT;
    task_state_segment.trap = (uint16_t)(TSS_LIMIT & 0xFF);
}

tss_t* gdt_get_tss(void) {
    return &task_state_segment;
}

void gdt_set_kernel_stack(uint32_t esp0, uint16_t ss0) {
    task_state_segment.esp0 = esp0;
    task_state_segment.ss0 = ss0;
}

// ----------------------------------------------------------------------------
// INITIALISATION
// ----------------------------------------------------------------------------

void gdt_init(void) {
    // The null descriptor must be all zeroes. The CPU raises #GP when it is
    // loaded into a segment register, which turns a null pointer into a
    // trap rather than execution at address zero.
    memset(gdt, 0, sizeof(gdt));

    tss_init();

    // index 1: kernel code. Flat 4GB, ring 0, readable.
    //
    // D/B is set, so the default operand size is 32 bits. Without it every
    // push and pop in ring 0 would default to 16-bit and the kernel would
    // corrupt its own stack in a way that is very hard to read.
    gdt_set_gate(1, 0, GDT_LIMIT, GDT_ACCESS_CODE_RW,
                 GDT_GRANULARITY_4K | GDT_32BIT | GDT_LIMIT_16BIT);

    // index 2: kernel data. Flat 4GB, ring 0, writable. D/B set so that a
    // push of a 32-bit register in ring 0 uses 32-bit stack operations, which
    // must match what the compiler generated for the push.
    gdt_set_gate(2, 0, GDT_LIMIT, GDT_ACCESS_DATA_RW,
                 GDT_GRANULARITY_4K | GDT_32BIT | GDT_LIMIT_16BIT);

    // index 3: user code. Identical to the kernel code segment except DPL=3.
    // This is the descriptor a VMX cartridge executes under.
    gdt_set_gate(3, 0, GDT_LIMIT, GDT_ACCESS_CODE_RW_R3,
                 GDT_GRANULARITY_4K | GDT_32BIT | GDT_LIMIT_16BIT);

    // index 4: user data. DPL=3, writable. This backs every user stack and
    // every VMX code heap.
    gdt_set_gate(4, 0, GDT_LIMIT, GDT_ACCESS_DATA_RW_R3,
                 GDT_GRANULARITY_4K | GDT_32BIT | GDT_LIMIT_16BIT);

    // index 5: the TSS descriptor. Available, not busy. A busy TSS is what
    // LTR sets and LTR is only legal for a task-switch path we do not use.
    //
    // The limit matters more here than anywhere else. The CPU reads esp0 at
    // offset 4 and the trap field at offset 86 on every interrupt, and the
    // segment limit bounds both reads. The flags byte is 0x00 rather than
    // GDT_GRANULARITY_4K | GDT_32BIT because a TSS descriptor must have the
    // granularity bit clear or the CPU refuses to load it.
    gdt_set_gate(5, (uint32_t)(uintptr_t)&task_state_segment, TSS_LIMIT,
                 GDT_ACCESS_TSS, 0x00);

    // index 6: the TSS data segment. 16-bit, present, ring 0. It exists so the
    // CPU recognises the TSS storage as not being an ordinary segment.
    gdt_set_gate(6, (uint32_t)(uintptr_t)&task_state_segment, TSS_LIMIT,
                 GDT_ACCESS_DATA_RW, GDT_LIMIT_16BIT);

    // Load the pseudo-descriptor and switch to the new table.
    gdt_descriptor.limit = (uint16_t)((GDT_ENTRY_COUNT * sizeof(gdt_entry_t)) - 1);
    gdt_descriptor.base  = (uint32_t)(uintptr_t)gdt;

    // Reload CS via a far jump and every other segment via a reload. This is
    // the one operation C cannot express.
    gdt_flush(KERNEL_CODE_SEG, KERNEL_DATA_SEG);

    // Ask the CPU where it thinks the table is. If the flush silently did
    // nothing, every segment register would still point into the bootstrap GDT
    // from boot.S, which happens to work right up until a ring 3 process tries
    // to run and then takes an unexplained #GP. Verifying here turns that into
    // a boot that stops with a clear message.
    if (!gdt_verify()) {
        panic("GDT: the CPU did not accept the descriptor table at %p "
              "with a limit of %u bytes. Every segment register would be "
              "pointing at the wrong table.",
              (void*)(uintptr_t)gdt,
              (uint32_t)((GDT_ENTRY_COUNT * sizeof(gdt_entry_t)) - 1));
    }

    // Load the TSS into the CPU. This must happen exactly once: LTR on an
    // already-busy TSS raises #GP.
    tss_flush();

    banner_init("GDT", "global descriptor table + TSS", true);
}

bool gdt_verify(void) {
    // SGDT stores a pseudo-descriptor into memory rather than into a register.
    // The destination is initialised first so the read is not technically
    // undefined even on a path where the instruction is skipped.
    //
    // The "=m" constraint declares that the instruction writes the operand, so
    // the compiler cannot conclude that the variable still holds what it was
    // set to and delete the comparison. The "memory" clobber stops it from
    // caching any other memory across the instruction, which matters because
    // the compiler cannot know that SGDT has no effect on ordinary memory.
    gdt_pseudo_descriptor_t current;
    current.limit = 0;
    current.base  = 0;

    __asm__ volatile ("sgdt %0" : "=m"(current) : : "memory");

    uint16_t expected_limit = (uint16_t)((GDT_ENTRY_COUNT * sizeof(gdt_entry_t)) - 1);

    if (current.base != (uint32_t)(uintptr_t)gdt) return false;
    if (current.limit != expected_limit) return false;
    return true;
}

void gdt_dump(void) {
    static const char* const names[GDT_ENTRY_COUNT] = {
        "null", "kernel code", "kernel data", "user code",
        "user data", "TSS", "TSS data"
    };

    printk("GDT at %p, %u entries, %u bytes\n",
           (void*)(uintptr_t)gdt, GDT_ENTRY_COUNT, GDT_ENTRY_COUNT * 8);

    for (uint32_t i = 0; i < GDT_ENTRY_COUNT; i++) {
        gdt_entry_t e = gdt[i];

        uint32_t base = (uint32_t)e.base_low
                      | ((uint32_t)e.base_middle << 16)
                      | ((uint32_t)e.base_high << 24);

        uint32_t limit = (uint32_t)e.limit_low
                       | (((uint32_t)e.granularity_and_length & 0x0F) << 16);

        bool granularity = (e.granularity_and_length & GDT_GRANULARITY_4K) != 0;
        if (granularity) limit *= 4096;

        bool present = (e.access & 0x80) != 0;
        bool is_code = (e.access & 0x10) != 0;

        printk("  [%u] %-12s sel=0x%02X base=0x%08X limit=0x%08X %s ",
               i, names[i], (unsigned)(i << 3), base, limit,
               present ? "present" : "NOT PRESENT");

        printk("%s\n", is_code ? "code" : "data");

        if (i == 0) continue;   // the null descriptor has no meaningful access byte

        printk("       access=0x%02X (%s, %s, %s)\n",
               e.access, s_flag_name(e.access), ring_name(e.access),
               access_type_name(e.access));
    }

    printk("TSS at %p, %u bytes\n", (void*)(uintptr_t)&task_state_segment,
           (uint32_t)sizeof(tss_t));
    printk("  esp0=0x%08X ss0=0x%04X iomap_base=%u\n",
           task_state_segment.esp0, task_state_segment.ss0,
           task_state_segment.iomap_base);
}