#ifndef IDT_H
#define IDT_H

#include <stdint.h>

/* 16-byte IDT entry for x86_64 Long Mode */
struct idt_entry_struct {
    uint16_t offset_1;   /* Target RIP bits 0..15 */
    uint16_t selector;   /* Code segment selector (0x08) */
    uint8_t  ist;        /* Bits 0..2: Interrupt Stack Table index, rest 0 */
    uint8_t  type_attr;  /* Type and attributes (0x8E = 64-bit interrupt gate, 0xEE = user gate) */
    uint16_t offset_2;   /* Target RIP bits 16..31 */
    uint32_t offset_3;   /* Target RIP bits 32..63 */
    uint32_t zero;       /* Reserved, must be 0 */
} __attribute__((packed));

/* IDT pointer structure loaded by lidt (10 bytes on x86_64) */
struct idt_ptr_struct {
    uint16_t limit;
    uint64_t base;
} __attribute__((packed));

void init_idt(void);
void idt_set_gate(uint8_t num, uint64_t base, uint16_t sel, uint8_t flags);

#endif /* IDT_H */
