#ifndef GDT_H
#define GDT_H

#include <stdint.h>

/* Standard 8-byte GDT entry (code and data segments) */
struct gdt_entry_struct {
    uint16_t limit_low;
    uint16_t base_low;
    uint8_t  base_middle;
    uint8_t  access;
    uint8_t  granularity;
    uint8_t  base_high;
} __attribute__((packed));

/* 16-byte TSS descriptor for x86_64 Long Mode */
struct tss64_descriptor_struct {
    uint16_t limit_low;
    uint16_t base_low;
    uint8_t  base_middle;
    uint8_t  access;
    uint8_t  granularity;
    uint8_t  base_high;
    uint32_t base_upper;
    uint32_t reserved;
} __attribute__((packed));

/* GDT pointer structure loaded by lgdt (10 bytes on x86_64) */
struct gdt_ptr_struct {
    uint16_t limit;
    uint64_t base;
} __attribute__((packed));

/* 64-bit Task State Segment (TSS) */
struct tss_entry_struct {
    uint32_t reserved0;
    uint64_t rsp0;  /* Stack pointer loaded by CPU upon Ring 3 -> Ring 0 interrupt */
    uint64_t rsp1;
    uint64_t rsp2;
    uint64_t reserved1;
    uint64_t ist1;  /* Interrupt Stack Table pointers */
    uint64_t ist2;
    uint64_t ist3;
    uint64_t ist4;
    uint64_t ist5;
    uint64_t ist6;
    uint64_t ist7;
    uint64_t reserved2;
    uint16_t reserved3;
    uint16_t iomap_base;
} __attribute__((packed));

typedef struct tss_entry_struct tss_entry_t;

extern void gdt_flush(uint64_t gdt_ptr_addr);
extern void tss_flush(void);

void init_gdt(void);
void set_kernel_stack(uint64_t rsp0);

#endif /* GDT_H */
