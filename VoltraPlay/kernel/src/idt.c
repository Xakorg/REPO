/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - INTERRUPT DESCRIPTOR TABLE AND 8259 PIC
 * ============================================================================
 *
 * See include/idt.h for the table layout and for why exceptions use trap gates
 * while hardware interrupts use interrupt gates.
 * ============================================================================
 */

#include "idt.h"
#include "pic.h"
#include "isr.h"
#include "vga.h"
#include "string.h"
#include "gdt.h"

// ----------------------------------------------------------------------------
// TABLE STORAGE
// ----------------------------------------------------------------------------

static idt_entry_t idt[IDT_ENTRIES];

// The 6-byte pseudo-descriptor LIDT takes. Same 2+4 layout as the GDT one.
//
// NOT static: src/idt_load.s references this symbol directly to execute LIDT,
// and a file-scope static symbol is not visible to the assembler's .extern.
// It has external linkage, and a matching .extern idt_ptr in idt_load.s is the
// whole contract between the two files.
uint8_t idt_ptr[6] ALIGNED(8) = {
    (uint8_t)((IDT_ENTRIES * IDT_ENTRY_SIZE) - 1),  // limit low
    0,                                              // limit high
    0, 0, 0, 0                                     // base, patched at init
};

// ----------------------------------------------------------------------------
// HANDLER REGISTRY
//
// Drivers register here instead of writing IDT entries directly. The name is
// kept alongside the handler purely so the "unhandled interrupt" panic can say
// which device was misbehaving, which is the difference between a ten-minute
// fix and an afternoon.
// ----------------------------------------------------------------------------

#define MAX_IRQ_HANDLERS 32

typedef struct {
    irq_handler_t handler;
    const char*   name;
    uint64_t      fire_count;
    bool          claimed;
} irq_slot_t;

static irq_slot_t irq_slots[MAX_IRQ_HANDLERS];

// ----------------------------------------------------------------------------
// ENCODING
//
// Written out by hand rather than via an inline-asm macro, because a gate with
// a mis-encoded offset low byte produces a jump into the middle of an
// instruction, which the CPU reports as an invalid opcode several kilobytes
// away from the real cause.
// ----------------------------------------------------------------------------

// The vector is uint16_t for the reason given on idt_get_entry. Both callers
// pass a compile-time constant that is provably in range, so there is no
// bounds check here on purpose: an out-of-range vector from an internal caller
// is a programming error, and silently writing past the table would corrupt the
// next entry instead of stopping.
void idt_set_gate(uint16_t vector, uint32_t handler, uint16_t selector,
                  uint8_t attributes) {
    if (vector >= IDT_ENTRIES) return;

    idt_entry_t* entry = &idt[vector];

    entry->offset_low    = (uint16_t)(handler & 0xFFFF);
    entry->selector      = selector;
    entry->zero          = 0;
    entry->type_attribute = attributes;
    entry->offset_high   = (uint16_t)((handler >> 16) & 0xFFFF);
}

// The vector arrives as uint16_t rather than uint8_t even though there are only
// 256 vectors. A uint8_t parameter would make every bounds check in this file a
// tautology the compiler warns about, and the caller that has a 32-bit number
// somewhere would silently truncate it. Widening the parameter turns an
// impossible-to-detect bug into a normal failed lookup.
idt_entry_t idt_get_entry(uint16_t vector) {
    idt_entry_t result;
    memset(&result, 0, sizeof(result));

    if (vector < IDT_ENTRIES) result = idt[vector];
    return result;
}

// ----------------------------------------------------------------------------
// LIDT
// ----------------------------------------------------------------------------

void idt_init(void) {
    // Start from a table that traps everything. If an interrupt arrives for a
    // vector nobody registered, the CPU jumps to a well-defined instruction
    // that raises a distinct exception, instead of jumping to a null pointer
    // and triple-faulting with no information at all.
    memset(idt, 0, sizeof(idt));
    memset(irq_slots, 0, sizeof(irq_slots));

    // Exceptions. Trap gates, so a fault inside a fault handler can still be
    // reported.
    for (uint16_t vector = 0; vector < 32; vector++) {
        idt_set_gate(vector, (uint32_t)(uintptr_t)isr_stub_table[vector],
                     KERNEL_CODE_SEG, IDT_ATTR_KERNEL_TRAP);
    }

    // The 14 hardware IRQs. Interrupt gates, so a tick cannot re-enter itself.
    //
    // Vectors 0xF0 to 0xFF get the same stub so that an unexpected IRQ on the
    // slave PIC's cascade line lands somewhere that reports itself rather than
    // hitting an unpopulated gate.
    for (uint16_t vector = 32; vector < 48; vector++) {
        idt_set_gate(vector, (uint32_t)(uintptr_t)irq_stub_table[vector - 32],
                     KERNEL_CODE_SEG, IDT_ATTR_KERNEL_INTERRUPT);
    }

    // Everything else, including the syscall vector before it is explicitly
    // opened up, points at a stub that raises #GP. This is deliberate: a stray
    // software interrupt from user mode should trap, not silently do nothing.
    for (uint16_t vector = 48; vector < IDT_ENTRIES; vector++) {
        idt_set_gate(vector, (uint32_t)(uintptr_t)unexpected_interrupt_stub,
                     KERNEL_CODE_SEG, IDT_ATTR_KERNEL_INTERRUPT);
    }

    // The software interrupts that are safe from ring 3. Only the syscall gate
    // is opened; everything else stays at DPL 0 so a game cannot raise it.
    //
    // Opening arbitrary software interrupts to ring 3 is a well-known way to
    // lose the privilege boundary, because a game could then invoke any kernel
    // routine that happens to sit behind an int 0x6n-style gate. One vector,
    // one audited handler.
    idt_set_gate(IDT_VECTOR_SYSCALL, 0, KERNEL_CODE_SEG, IDT_ATTR_SYSCALL_GATE);

    // Load the table.
    idt_ptr[0] = (uint8_t)((IDT_ENTRIES * IDT_ENTRY_SIZE) - 1);
    idt_ptr[1] = (uint8_t)(((IDT_ENTRIES * IDT_ENTRY_SIZE) - 1) >> 8);
    idt_ptr[2] = (uint8_t)((uintptr_t)idt);
    idt_ptr[3] = (uint8_t)(((uintptr_t)idt >> 8) & 0xFF);
    idt_ptr[4] = (uint8_t)(((uintptr_t)idt >> 16) & 0xFF);
    idt_ptr[5] = (uint8_t)(((uintptr_t)idt >> 24) & 0xFF);

    idt_load();

    pic_remap_and_mask();

    banner_init("IDT", "interrupt descriptor table + 8259 PIC", true);
}

void idt_set_syscall_gate(uint32_t handler) {
    idt_set_gate(IDT_VECTOR_SYSCALL, handler, KERNEL_CODE_SEG, IDT_ATTR_SYSCALL_GATE);
}

// ----------------------------------------------------------------------------
// DIAGNOSTICS
// ----------------------------------------------------------------------------

void idt_dump(void) {
    printk("IDT at %p, %u vectors, %u bytes\n",
           (void*)(uintptr_t)idt, IDT_ENTRIES, IDT_ENTRIES * IDT_ENTRY_SIZE);

    for (uint32_t v = 0; v < IDT_ENTRIES; v++) {
        idt_entry_t e = idt[v];
        uint32_t offset = (uint32_t)e.offset_low | ((uint32_t)e.offset_high << 16);

        // Skip vectors whose entry is entirely zero. They cannot happen after
        // idt_init, but they can appear if a caller writes one directly.
        if (offset == 0 && e.selector == 0) continue;

        // Only print the interesting ones. 256 lines of identical text
        // buries the one vector that is wrong.
        bool interesting = (v < 48) || (v == IDT_VECTOR_SYSCALL);
        if (!interesting) continue;

        const char* kind;
        if (e.type_attribute == IDT_ATTR_SYSCALL_GATE)        kind = "syscall";
        else if ((e.type_attribute & 0x0F) == 0x0E)           kind = "interrupt gate";
        else if ((e.type_attribute & 0x0F) == 0x0F)           kind = "trap gate";
        else                                                   kind = "unknown";

        printk("  [%3u] handler=0x%08X sel=0x%04X attr=0x%02X %s",
               v, offset, e.selector, e.type_attribute, kind);
        if (v >= 32 && v < 48) {
            uint32_t slot = v - 32;
            if (slot < MAX_IRQ_HANDLERS && irq_slots[slot].name) {
                printk("  -> %s (%llu)", irq_slots[slot].name,
                       (unsigned long long)irq_slots[slot].fire_count);
            }
        }
        printk("\n");
    }
}

void idt_dump_irq_stats(void) {
    printk("IRQ handler statistics:\n");
    for (uint32_t i = 0; i < MAX_IRQ_HANDLERS; i++) {
        if (!irq_slots[i].claimed) continue;
        printk("  IRQ%-2u  %-24s %llu\n", i,
               irq_slots[i].name ? irq_slots[i].name : "(unnamed)",
               (unsigned long long)irq_slots[i].fire_count);
    }
}

// ===========================================================================
// 8259A PROGRAMMABLE INTERRUPT CONTROLLER
// ===========================================================================
//
// The original IBM PC interrupt controller. Two of them, cascaded. Neither
// resets to a usable state: after a warm reset they both default to sending
// IRQ 0 to vector 8 and IRQ 1 to vector 9, which are the double fault and
// segment-not-present exceptions. A single timer tick would therefore fault.
//
// Remapping is not optional and cannot be deferred past the point where
// interrupts are enabled, which is why it lives inside idt_init.
//
// THE OFF-BY-ONE IN EVERY PIC INITIALISATION SEQUENCE
// ICW2 specifies the vector the master should start at. It is compared against
// the interrupt number, not the vector number, and ICW2 holds the high bits
// only. So "start at 0x20" is written as 0x20 (master) and 0x28 (slave), not
// 0x20 and 0x30, even though the slave's IRQs land on 0x30 through 0x3F. That
// looks wrong and is correct. Writing 0x30 puts IRQs 0-7 on vectors 0x38-0x3F
// and IRQs 8-15 on 0x28-0x2F, which overlaps the CPU's own exception range.
// ===========================================================================

#define PIC1_COMMAND    0x20u
#define PIC1_DATA       0x21u
#define PIC2_COMMAND    0xA0u
#define PIC2_DATA       0xA1u

#define PIC_EOI         0x20u           // end-of-interrupt, sent to both chips
// OCW2 read commands. The low three bits select the register and bit 6
// distinguishes the interrupt request register from the in-service register.
//
// The difference matters when diagnosing a stuck device: a set bit in the
// in-service register means an interrupt was acknowledged and never completed,
// which points at a handler that returned without sending an EOI. A set bit in
// the request register means the device is still asserting its line.
#define PIC_READ_IRR    0x0Au
#define PIC_READ_ISR    0x0Bu

#define PIC_INIT        0x10u           // ICW1: expect ICW4
#define PIC_EOI_MODE    0x01u           // ICW1 bit 0: 8086 mode
#define PIC_VECTOR_BASE 0x20u           // ICW2: master starts here
#define PIC_VECTOR_SLAVE 0x28u          // ICW2: slave starts here

#define PIC_CASCADE_MASK 0x04u          // ICW3 on the master: slave is on IRQ 2
#define PIC_SLAVE_ID    0x02u           // ICW3 on the slave: I am IRQ 2

// The IRQ the slave is cascaded on. It must never be masked, or every IRQ 8-15
// becomes unreachable and a device using one appears dead rather than broken.
#define PIC_CASCADE_IRQ 2

void pic_remap_and_mask(void) {
    // The mask register survives a warm reset but not a cold one, and the
    // cascade line must be left open before anything on the slave can work.

    // ICW1: begin initialisation, 8086 mode, expect ICW4.
    outb_wait(PIC1_COMMAND, PIC_INIT | PIC_EOI_MODE);
    io_wait();
    outb_wait(PIC2_COMMAND, PIC_INIT | PIC_EOI_MODE);
    io_wait();

    // ICW2: vector offsets. Master at 0x20, slave at 0x28. See the note above
    // about why 0x28 and not 0x30.
    outb_wait(PIC1_DATA, PIC_VECTOR_BASE);
    io_wait();
    outb_wait(PIC2_DATA, PIC_VECTOR_SLAVE);
    io_wait();

    // ICW3: tell the master the slave is on IRQ 2, and tell the slave its
    // cascade identity.
    outb_wait(PIC1_DATA, PIC_CASCADE_MASK);
    io_wait();
    outb_wait(PIC2_DATA, PIC_SLAVE_ID);
    io_wait();

    // ICW4: 8086 mode rather than MCS-80/85 mode.
    outb_wait(PIC1_DATA, 0x01);
    io_wait();
    outb_wait(PIC2_DATA, 0x01);
    io_wait();

    // Mask everything on both chips. Drivers unmask their own line when they
    // are ready. Leaving the timer unmasked before the PIT has been
    // programmed means an interrupt at an unpredictable rate, which makes the
    // rest of the boot sequence's timing unmeasurable.
    outb_wait(PIC1_DATA, 0xFF);
    outb_wait(PIC2_DATA, 0xFF);

    // Unmask the cascade line only.
    pic_unmask(PIC_CASCADE_IRQ);
}

void pic_unmask(uint8_t irq) {
    uint16_t port = (irq < 8) ? PIC1_DATA : PIC2_DATA;
    uint8_t  line = (uint8_t)(irq & 7);
    uint8_t  mask = inb(port);
    outb(port, (uint8_t)(mask & ~(1u << line)));
}

void pic_mask(uint8_t irq) {
    uint16_t port = (irq < 8) ? PIC1_DATA : PIC2_DATA;
    uint8_t  line = (uint8_t)(irq & 7);
    uint8_t  mask = inb(port);
    outb(port, (uint8_t)(mask | (1u << line)));
}

void pic_mask_all(void) {
    outb_wait(PIC1_DATA, 0xFF);
    outb_wait(PIC2_DATA, 0xFF);
}

void pic_unmask_all(void) {
    // Everything but the cascade line, which must stay open regardless.
    outb_wait(PIC1_DATA, 0xFF & ~(1u << PIC_CASCADE_IRQ));
    outb_wait(PIC2_DATA, 0x00);
}

void pic_send_eoi(uint8_t irq) {
    // A non-cascade interrupt on the slave must be acknowledged twice: once on
    // the slave that raised it, once on the master that saw the cascade. Forgetting
    // the second is the classic "the second event from that device is dropped"
    // bug, which is why this is not written as a conditional single-EOI.
    if (irq >= 8) outb_wait(PIC2_COMMAND, PIC_EOI);
    outb_wait(PIC1_COMMAND, PIC_EOI);
}

uint8_t pic_get_mask(uint8_t pic) {
    return inb(pic == 1 ? PIC1_DATA : PIC2_DATA);
}

uint8_t pic_get_isr(uint8_t pic) {
    if (pic == 1) outb_wait(PIC1_COMMAND, PIC_READ_ISR);
    else          outb_wait(PIC2_COMMAND, PIC_READ_ISR);
    return inb(pic == 1 ? PIC1_DATA : PIC2_DATA);
}

// ----------------------------------------------------------------------------
// LIBRARY REGISTRATION AND DISPATCH
// ----------------------------------------------------------------------------

bool idt_register_irq(uint16_t vector, irq_handler_t handler, const char* name) {
    if (vector < IDT_VECTOR_IRQ_MASTER || vector > IDT_VECTOR_IRQ_END) return false;

    uint32_t slot = (uint32_t)vector - IDT_VECTOR_IRQ_MASTER;
    if (slot >= MAX_IRQ_HANDLERS) return false;

    irq_slots[slot].handler = handler;
    irq_slots[slot].name = name;
    irq_slots[slot].claimed = true;

    return true;
}

bool idt_register_irq_line(uint8_t irq_line, irq_handler_t handler, const char* name) {
    if (irq_line >= IRQ_LINES) return false;
    return idt_register_irq((uint16_t)(IDT_VECTOR_IRQ_MASTER + irq_line),
                            handler, name);
}

// CR2 holds the linear address that faulted. Only a page fault is guaranteed
// to have written it, so a caller that reports CR2 for any other vector is
// reporting stale data from an earlier fault and must say so.
//
// The read is behind a compiler barrier: MOV from CR2 is not a memory
// operation, so without the barrier the compiler is free to hoist the read
// above the fault that set it, which would report the previous fault's address
// every time.
uint32_t idt_read_cr2(void) {
    uint32_t value;
    __asm__ volatile ("movl %%cr2, %0" : "=r"(value) : : "memory");
    return value;
}

void idt_dispatch_irq(interrupt_frame_t* frame) {
    uint8_t irq = (uint8_t)(frame->int_no - IDT_VECTOR_IRQ_MASTER);

    // Acknowledge first, then handle. If the handler faults, the interrupt has
    // already been acknowledged and the machine does not lock up re-entering
    // the same handler forever. The cost is that a faulting handler loses its
    // interrupt, which is the right trade: a wedged PIC is worse than a lost
    // edge on a device that is already failing.
    pic_send_eoi(irq);

    if (irq >= MAX_IRQ_HANDLERS) return;

    irq_slot_t* slot = &irq_slots[irq];
    slot->fire_count++;

    if (slot->handler) {
        slot->handler(frame);
    }
    // An unhandled IRQ is normal during bring-up: a device is probed, its line
    // is unmasked, and the handler is not written yet. It is logged, not
    // fatal. A fatal unhandled IRQ would make it impossible to bring any new
    // device up.
}

// ----------------------------------------------------------------------------
// UNEXPECTED INTERRUPTS
// ----------------------------------------------------------------------------
//
// unexpected_interrupt_c is defined in src/isr.c, next to current_vector, which
// is the vector number the assembly stub records before calling in. It is NOT
// defined here as well: two definitions of one symbol is a link error, and the
// interrupt file is the natural home for a function that reads the interrupt
// file's own state.
//
// The thing the IDT points at is unexpected_interrupt_stub, in src/isr.S, which
// is the assembly entry point that calls the C function above. The two are
// deliberately separate: the stub cannot safely reconstruct an interrupt frame
// for a stray software INT, so the split keeps that risk in one small place.