#include "isr.h"
#include "vga.h"
#include "string.h"
#include "ports.h"

extern void timer_callback(registers_t *regs);
extern void syscall_handler(registers_t *regs);

static const char *exception_messages[] = {
    "Division By Zero", "Debug", "Non Maskable Interrupt", "Breakpoint", "Overflow",
    "Out of Bounds", "Invalid Opcode", "No Coprocessor", "Double Fault",
    "Coprocessor Segment Overrun", "Bad TSS", "Segment Not Present",
    "Stack Fault", "General Protection Fault", "Page Fault", "Unknown Interrupt",
    "Coprocessor Fault", "Alignment Check", "Machine Check",
    "SIMD Floating-Point Exception", "Virtualization Exception", "Control Protection Exception",
    "Reserved", "Reserved", "Reserved", "Reserved", "Reserved", "Reserved",
    "Reserved", "Reserved", "Security Exception", "Reserved"
};

void isr_handler(registers_t *regs) {
    if (regs->int_no == 128) {
        syscall_handler(regs);
        return;
    }

    if (regs->int_no >= 32 && regs->int_no <= 47) {
        // Hardware IRQ Received
        if (regs->int_no == 32) {
            timer_callback(regs);
        }

        // Send EOI to PICs
        if (regs->int_no >= 40) outb(0xA0, 0x20); // Slave
        outb(0x20, 0x20); // Master
        return;
    }

    // CPU Exception!
    terminal_setcolor(vga_entry_color(VGA_COLOR_WHITE, VGA_COLOR_RED));
    printk("\n[!!! FATAL 64-BIT KERNEL PANIC !!!]\n");
    printk(">> EXCEPTION: ");
    if (regs->int_no < 32) {
        printk(exception_messages[regs->int_no]);
    } else {
        printk("Unknown Interrupt Vector");
    }
    printk("\n");

    printk(">> RIP (Instruction Pointer): 0x%016llx  CS: 0x%04llx\n", (unsigned long long)regs->rip, (unsigned long long)regs->cs);
    printk("   RFLAGS: 0x%016llx  RSP: 0x%016llx  SS: 0x%04llx\n", (unsigned long long)regs->rflags, (unsigned long long)regs->rsp, (unsigned long long)regs->ss);
    printk("   RAX: 0x%016llx  RBX: 0x%016llx\n", (unsigned long long)regs->rax, (unsigned long long)regs->rbx);
    printk("   RCX: 0x%016llx  RDX: 0x%016llx\n", (unsigned long long)regs->rcx, (unsigned long long)regs->rdx);
    printk("   RSI: 0x%016llx  RDI: 0x%016llx\n", (unsigned long long)regs->rsi, (unsigned long long)regs->rdi);
    printk("   RBP: 0x%016llx  ERR: 0x%016llx\n", (unsigned long long)regs->rbp, (unsigned long long)regs->err_code);
    printk("   R8:  0x%016llx  R9:  0x%016llx\n", (unsigned long long)regs->r8,  (unsigned long long)regs->r9);
    printk("   R10: 0x%016llx  R11: 0x%016llx\n", (unsigned long long)regs->r10, (unsigned long long)regs->r11);
    printk("   R12: 0x%016llx  R13: 0x%016llx\n", (unsigned long long)regs->r12, (unsigned long long)regs->r13);
    printk("   R14: 0x%016llx  R15: 0x%016llx\n", (unsigned long long)regs->r14, (unsigned long long)regs->r15);

    printk("\n>> KERNEL HALTED TO PROTECT HARDWARE.\n");
    while(1) { asm volatile("cli; hlt"); }
}
