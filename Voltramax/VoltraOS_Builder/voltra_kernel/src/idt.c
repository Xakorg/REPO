#include "idt.h"
#include "vga.h"
#include "string.h"

extern void idt_flush(uint64_t idt_ptr_addr);

// 32 CPU Exception Handlers
extern void isr0(); extern void isr1(); extern void isr2(); extern void isr3();
extern void isr4(); extern void isr5(); extern void isr6(); extern void isr7();
extern void isr8(); extern void isr9(); extern void isr10(); extern void isr11();
extern void isr12(); extern void isr13(); extern void isr14(); extern void isr15();
extern void isr16(); extern void isr17(); extern void isr18(); extern void isr19();
extern void isr20(); extern void isr21(); extern void isr22(); extern void isr23();
extern void isr24(); extern void isr25(); extern void isr26(); extern void isr27();
extern void isr28(); extern void isr29(); extern void isr30(); extern void isr31();

// Hardware IRQs
extern void irq0();
extern void irq1();
extern void irq12();

// System Call Hook
extern void isr128();

static struct idt_entry_struct idt_entries[256];
static struct idt_ptr_struct   idt_ptr;

void idt_set_gate(uint8_t num, uint64_t base, uint16_t sel, uint8_t flags) {
    idt_entries[num].offset_1  = (uint16_t)(base & 0xFFFF);
    idt_entries[num].selector  = sel;
    idt_entries[num].ist       = 0;
    idt_entries[num].type_attr = flags;
    idt_entries[num].offset_2  = (uint16_t)((base >> 16) & 0xFFFF);
    idt_entries[num].offset_3  = (uint32_t)((base >> 32) & 0xFFFFFFFF);
    idt_entries[num].zero      = 0;
}

void init_idt(void) {
    idt_ptr.limit = sizeof(idt_entries) - 1;
    idt_ptr.base  = (uint64_t)(uintptr_t)&idt_entries;

    memset(&idt_entries, 0, sizeof(idt_entries));

    idt_set_gate( 0, (uint64_t)(uintptr_t)isr0, 0x08, 0x8E);
    idt_set_gate( 1, (uint64_t)(uintptr_t)isr1, 0x08, 0x8E);
    idt_set_gate( 2, (uint64_t)(uintptr_t)isr2, 0x08, 0x8E);
    idt_set_gate( 3, (uint64_t)(uintptr_t)isr3, 0x08, 0x8E);
    idt_set_gate( 4, (uint64_t)(uintptr_t)isr4, 0x08, 0x8E);
    idt_set_gate( 5, (uint64_t)(uintptr_t)isr5, 0x08, 0x8E);
    idt_set_gate( 6, (uint64_t)(uintptr_t)isr6, 0x08, 0x8E);
    idt_set_gate( 7, (uint64_t)(uintptr_t)isr7, 0x08, 0x8E);
    idt_set_gate( 8, (uint64_t)(uintptr_t)isr8, 0x08, 0x8E);
    idt_set_gate( 9, (uint64_t)(uintptr_t)isr9, 0x08, 0x8E);
    idt_set_gate(10, (uint64_t)(uintptr_t)isr10, 0x08, 0x8E);
    idt_set_gate(11, (uint64_t)(uintptr_t)isr11, 0x08, 0x8E);
    idt_set_gate(12, (uint64_t)(uintptr_t)isr12, 0x08, 0x8E);
    idt_set_gate(13, (uint64_t)(uintptr_t)isr13, 0x08, 0x8E);
    idt_set_gate(14, (uint64_t)(uintptr_t)isr14, 0x08, 0x8E);
    idt_set_gate(15, (uint64_t)(uintptr_t)isr15, 0x08, 0x8E);
    idt_set_gate(16, (uint64_t)(uintptr_t)isr16, 0x08, 0x8E);
    idt_set_gate(17, (uint64_t)(uintptr_t)isr17, 0x08, 0x8E);
    idt_set_gate(18, (uint64_t)(uintptr_t)isr18, 0x08, 0x8E);
    idt_set_gate(19, (uint64_t)(uintptr_t)isr19, 0x08, 0x8E);
    idt_set_gate(20, (uint64_t)(uintptr_t)isr20, 0x08, 0x8E);
    idt_set_gate(21, (uint64_t)(uintptr_t)isr21, 0x08, 0x8E);
    idt_set_gate(22, (uint64_t)(uintptr_t)isr22, 0x08, 0x8E);
    idt_set_gate(23, (uint64_t)(uintptr_t)isr23, 0x08, 0x8E);
    idt_set_gate(24, (uint64_t)(uintptr_t)isr24, 0x08, 0x8E);
    idt_set_gate(25, (uint64_t)(uintptr_t)isr25, 0x08, 0x8E);
    idt_set_gate(26, (uint64_t)(uintptr_t)isr26, 0x08, 0x8E);
    idt_set_gate(27, (uint64_t)(uintptr_t)isr27, 0x08, 0x8E);
    idt_set_gate(28, (uint64_t)(uintptr_t)isr28, 0x08, 0x8E);
    idt_set_gate(29, (uint64_t)(uintptr_t)isr29, 0x08, 0x8E);
    idt_set_gate(30, (uint64_t)(uintptr_t)isr30, 0x08, 0x8E);
    idt_set_gate(31, (uint64_t)(uintptr_t)isr31, 0x08, 0x8E);

    // Hardware IRQs
    idt_set_gate(32, (uint64_t)(uintptr_t)irq0, 0x08, 0x8E);
    idt_set_gate(33, (uint64_t)(uintptr_t)irq1, 0x08, 0x8E);
    idt_set_gate(44, (uint64_t)(uintptr_t)irq12, 0x08, 0x8E);

    // System Call Hook (DPL 3 allows Ring 3 applications to invoke INT 0x80)
    idt_set_gate(128, (uint64_t)(uintptr_t)isr128, 0x08, 0xEE);

    idt_flush((uint64_t)(uintptr_t)&idt_ptr);

    printk("[VOLTRA KERNEL] 64-Bit Interrupt Descriptor Table (IDT) Loaded.\n");
}
