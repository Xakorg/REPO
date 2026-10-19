/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - INTERRUPT DESCRIPTOR TABLE
 * ============================================================================
 *
 * The CPU has no idea what to do with interrupt vector 0x80. It looks the
 * vector up in the IDT, finds nothing usable, and triple-faults. Loading a
 * valid IDT is therefore a precondition for enabling interrupts at all.
 *
 * HOW AN INTERRUPT BECOMES A C FUNCTION CALL
 *
 *   hardware pushes EFLAGS, CS, and the return address
 *              pushes SS and ESP if the privilege level changes
 *              loads CS:IP from the IDT entry
 *              clears IF if the entry's interrupt gate bit is set
 *              handler runs
 *              IRET pops the frame the hardware pushed
 *
 * The hardware half of that is 32-bit and fixed. The handler half needs
 * everything the CPU does not save: EAX, EBX, ECX, EDX, ESI, EDI, EBP. isr.S
 * pushes those before calling into C, and pops them after. That assembly is
 * the only reason this kernel has an isr.S file.
 *
 * THE TWO KINDS OF GATE
 *
 * A trap gate (0x8F) does not clear IF. An interrupt gate (0x8E) does.
 *
 * Exceptions use trap gates. A #DE or #PF that arrives while another is being
 * handled, which is common and not exceptional in practice, would deadlock the
 * CPU if the first handler had cleared IF: the second one could never be
 * serviced and the machine would hang with no way to report why. Trap gates let
 * the CPU re-enter the exception handler, which is why the handler code has to
 * be reentrant.
 *
 * Hardware interrupts use interrupt gates. A timer tick must not be able to
 * interrupt another timer tick, or the tick handler's counter would be
 * corrupted by a race.
 *
 * THE SPLIT WE USE
 *   0-31    CPU exceptions, handled in isr.c
 *   32-47   the two PIC cascades, one per chip
 *   48-255  device interrupts, dispatched through a registered handler table
 *
 * The last group is the important one for VoltraPlay. Games do not get to
 * install their own interrupt handlers. They call through the syscall gate
 * instead. Everything in ring 0 belongs to the kernel.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_IDT_H
#define VOLTRAPLAY_IDT_H

#include "vtypes.h"

// ----------------------------------------------------------------------------
// VECTOR LAYOUT
// ----------------------------------------------------------------------------

#define IDT_ENTRIES            256
#define IDT_ENTRY_SIZE         8

// CPU-generated exceptions.
#define IDT_VECTOR_DIVIDE_ERROR        0
#define IDT_VECTOR_DEBUG                1
#define IDT_VECTOR_NMI                  2
#define IDT_VECTOR_BREAKPOINT           3
#define IDT_VECTOR_OVERFLOW             4
#define IDT_VECTOR_BOUND_RANGE          5
#define IDT_VECTOR_INVALID_OPCODE       6
#define IDT_VECTOR_DEVICE_NOT_AVAIL     7
#define IDT_VECTOR_DOUBLE_FAULT         8
#define IDT_VECTOR_TSS                  10
#define IDT_VECTOR_SEGMENT_NOT_PRESENT  11
#define IDT_VECTOR_STACK_SEGMENT_FAULT  12
#define IDT_VECTOR_GENERAL_PROTECT      13
#define IDT_VECTOR_PAGE_FAULT           14
#define IDT_VECTOR_ALIGNMENT_CHECK      15
#define IDT_VECTOR_MACHINE_CHECK        18
#define IDT_VECTOR_SIMD_FP_EXCEPTION    19

// The PIC remap puts the master chip on these and the slave on the next
// sixteen, so device IRQs never collide with CPU exception vectors. Without
// the remap, IRQ 8 lands on vector 8, which is the double fault, and every
// RTC timer tick becomes a double fault.
#define IDT_VECTOR_IRQ_BASE             32
#define IDT_VECTOR_IRQ_MASTER           32
#define IDT_VECTOR_IRQ_SLAVE            40
#define IDT_VECTOR_IRQ_END              47

// Reserved by the CPU for its own use. Writing these raises #GP by design.
#define IDT_VECTOR_VIRTUALISER          48
#define IDT_VECTOR_VREDIR               49

// The syscall gate. Software interrupt, not an exception, which is why it is
// past the exception range. VMX cartridges reach the kernel only through this.
#define IDT_VECTOR_SYSCALL              0x80

// ----------------------------------------------------------------------------
// IDT ENTRY ENCODING
//
// Eight bytes, same awkward bit packing as a GDT entry. Fields:
//   63-48  offset high (always 0 in 32-bit mode)
//   47-32  segment selector
//   31-16  reserved, zero
//   15-0   offset low
//   15-8   type and attribute
//   7-0    offset low 8 bits
// ----------------------------------------------------------------------------

typedef struct {
    uint16_t offset_low;
    uint16_t selector;
    uint8_t  zero;                // always 0
    uint8_t  type_attribute;
    uint16_t offset_high;
} __attribute__((packed)) idt_entry_t;

_Static_assert(sizeof(idt_entry_t) == 8, "An IDT entry is exactly 8 bytes");

// Type attributes for the two gate kinds.
#define IDT_ATTR_INTERRUPT_GATE  0x8Eu   // clears IF on entry
#define IDT_ATTR_TRAP_GATE       0x8Fu   // leaves IF set
#define IDT_ATTR_32BIT           0x00u   // 32-bit gate
#define IDT_ATTR_PRESENT         0x80u
#define IDT_ATTR_DPL0            0x00u
#define IDT_ATTR_DPL3            0x60u   // DPL 3, so user mode can raise this

#define IDT_ATTR_KERNEL_INTERRUPT (IDT_ATTR_PRESENT | IDT_ATTR_INTERRUPT_GATE | IDT_ATTR_32BIT)
#define IDT_ATTR_KERNEL_TRAP      (IDT_ATTR_PRESENT | IDT_ATTR_TRAP_GATE | IDT_ATTR_32BIT)
#define IDT_ATTR_SYSCALL_GATE     (IDT_ATTR_PRESENT | IDT_ATTR_INTERRUPT_GATE | \
                                   IDT_ATTR_32BIT | IDT_ATTR_DPL3)

// ----------------------------------------------------------------------------
// INTERRUPT FRAME
//
// What isr.S builds before it calls into C. It has to contain exactly the
// registers isr_stub_handler expects, in the order isr_stub_handler pops them,
// which is why the struct and the assembly must be edited together.
//
// Segments and reserved words are declared even in ring 0, where the CPU did not
// push them, so that one handler shape serves both ring 0 and ring 3. The cost
// is sixteen bytes per interrupt; the benefit is that a single code path handles
// a fault from the OOBE exactly as it handles one from a game, with no
// conditional frame reconstruction.
// ----------------------------------------------------------------------------

typedef struct PACKED {
    uint32_t ds;                       // always zero: declared for uniformity
    uint32_t edi, esi, ebp, esp_dummy; // the compiler cannot know ESP changed
    uint32_t ebx, edx, ecx, eax;       // pushed by PUSHAD in isr.S
    uint32_t int_no, err_code;         // vector and CPU error code
    uint32_t eip, cs, eflags;          // pushed by the CPU
    uint32_t useresp, ss;              // pushed by the CPU only if CPL changed
} interrupt_frame_t;

// Verified against the pushes in isr.S:
//
//   uint32_t ds, edi, esi, ebp, esp, ebx, edx, ecx, eax   36   PUSHAD
//   uint32_t int_no, err_code                                8   stub or CPU
//   uint32_t eip, cs, eflags                                12   CPU
//   uint32_t useresp, ss                                     8   CPU, ring 3 only
//                                                                   64
//
// The ds word is never pushed. It is declared so that the offsets of every
// field C reads are identical in ring 0 and ring 3, which is what lets one
// handler serve both. The cost is eight bytes per interrupt and one branch in
// the handler; the benefit is not maintaining two frame layouts that must stay
// in step with the assembly.
_Static_assert(sizeof(interrupt_frame_t) == 64,
               "The frame must match the pushes in isr.S exactly");

// CR2, the faulting linear address. Read through idt_read_cr2 rather than an
// inline read here: the instruction sits behind a compiler barrier, and putting
// a volatile asm block into a header that every driver includes makes the
// header responsible for register clobbering it has no business declaring.
//
// Only #PF is guaranteed to have set it. Later processors also write CR2 on a
// #GP caused by a memory access, but relying on that would make the value
// meaningless for every other #GP, so it is only ever read for a page fault.
uint32_t idt_read_cr2(void);

// The extended frame adds the faulting address above the basic frame. Only the
// memory-management paths need it, and adding a word to every frame to serve
// one vector would cost every interrupt on the system.
typedef struct PACKED {
    uint32_t cr2;             // faulting linear address, meaningful for #PF
    interrupt_frame_t frame;
} extended_interrupt_frame_t;

_Static_assert(sizeof(extended_interrupt_frame_t) == 68,
               "The extended frame is CR2 followed by the basic frame");

// ----------------------------------------------------------------------------
// HANDLER SIGNATURES
// ----------------------------------------------------------------------------

// Called by isr.S for every vector that has a stub.
void isr_stub_handler(interrupt_frame_t* frame);

// Called by the IRQ stubs in isr.S for vectors 32-47.
void irq_stub_handler(interrupt_frame_t* frame);

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

void idt_init(void);

// Load the table into the CPU with LIDT. Defined in idt_load.s: the instruction
// takes a 6-byte memory operand whose width inline assembly cannot express
// cleanly, and a pseudo-descriptor of the wrong size loads without complaint and
// then delivers interrupts to the wrong handler.
void idt_load(void);

// Program one entry. handler is the address of the stub, not of the C
// function: the stub is what the CPU jumps to, and the C function is what the
// stub calls.
// The vector parameter is uint16_t and not uint8_t even though there are only
// 256 vectors. With a uint8_t every bounds check against IDT_ENTRIES is a
// tautology the compiler warns about, and a caller holding a wider number would
// silently truncate it to the wrong vector.
void idt_set_gate(uint16_t vector, uint32_t handler, uint16_t selector, uint8_t attributes);

// Reading an entry is a diagnostic path, so an out-of-range vector returns a
// zeroed entry rather than reading past the end of the table.
idt_entry_t idt_get_entry(uint16_t vector);

// Install the syscall gate. Kept separate from idt_init because the syscall
// ABI is a subsystem concern, not an interrupt-controller concern.
void idt_set_syscall_gate(uint32_t handler);

// Address of the assembly stub for CPU exception 'vector' (0-31). Exposed so
// idt_init can program all 32 gates in a loop without the table being spelled
// out twice.
extern void* isr_stub_table[32];

// Address of the assembly stub for hardware IRQ line 'irq' (0-15). Exposed for
// the same reason.
extern void* irq_stub_table[16];

// Target for any vector that has no registered handler. Defined in isr.S,
// because a stub reached by a stray INT from ring 3 cannot safely reconstruct a
// frame: the CPU pushes no error code for a software interrupt and the stack
// contents at the top are the caller's, not the CPU's. This one builds a small
// frame of its own and panics with the vector number.
void unexpected_interrupt_c(void);

// The assembly entry point every vector with no registered handler points at.
// Defined in isr.S. It is separate from unexpected_interrupt_c above because
// the stub is what the IDT points at and the C function is what the stub calls,
// and conflating the two is how a handler ends up being asked to unwind a
// frame that was never built.
extern void unexpected_interrupt_stub(void);

// Print the table. Used when an interrupt arrives for a vector with no gate.
void idt_dump(void);

// ----------------------------------------------------------------------------
// LIBRARY REGISTRATION
//
// Device drivers register a C function against a vector instead of writing the
// IDT themselves. That keeps every IDT write in one file and means a driver can
// be added without touching interrupt infrastructure.
//
// A NULL handler means the vector is claimed but unhandled, which is different
// from unclaimed: the stub still runs so the diagnostic path can record it.
// ----------------------------------------------------------------------------

typedef void (*irq_handler_t)(interrupt_frame_t* frame);

// Register a C function against an IRQ line. 'vector' is the IDT vector
// (32 through 47), not the hardware line number, because that is what the
// handler receives in the frame and converting twice invites a mistake. The
// conversion from line to vector happens once, in pic.h, and the drivers that
// think in lines use idt_register_irq_line instead.
bool idt_register_irq(uint16_t vector, irq_handler_t handler, const char* name);

// The same, taking the hardware IRQ line number from pic.h. This is what
// drivers call; idt_register_irq takes a vector because that is what the
// dispatch table is indexed by.
bool idt_register_irq_line(uint8_t irq_line, irq_handler_t handler, const char* name);

void idt_dispatch_irq(interrupt_frame_t* frame);

// Print a table of registered handlers and how many times each has fired. A
// driver that has stopped counting has had its line masked or its device
// disconnected, and this is how that is distinguished from a handler that is
// still being called but no longer doing anything.
void idt_dump_irq_stats(void);

#endif /* VOLTRAPLAY_IDT_H */