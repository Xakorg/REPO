#include "gdt.h"
#include "vga.h"
#include "string.h"

static struct gdt_entry_struct gdt_entries[8];
static struct gdt_ptr_struct   gdt_ptr;
static struct tss_entry_struct tss_entry;

static uint8_t emergency_kernel_stack[16384] __attribute__((aligned(16)));

static void gdt_set_gate(int32_t num, uint32_t base, uint32_t limit, uint8_t access, uint8_t gran) {
    gdt_entries[num].base_low    = (base & 0xFFFF);
    gdt_entries[num].base_middle = (base >> 16) & 0xFF;
    gdt_entries[num].base_high   = (base >> 24) & 0xFF;
    gdt_entries[num].limit_low   = (limit & 0xFFFF);
    gdt_entries[num].granularity = (limit >> 16) & 0x0F;
    gdt_entries[num].granularity |= gran & 0xF0;
    gdt_entries[num].access      = access;
}

static void write_tss64(int32_t num, uint64_t base, uint32_t limit) {
    struct tss64_descriptor_struct *tss_desc = (struct tss64_descriptor_struct *)&gdt_entries[num];
    tss_desc->limit_low = limit & 0xFFFF;
    tss_desc->base_low = base & 0xFFFF;
    tss_desc->base_middle = (base >> 16) & 0xFF;
    tss_desc->access = 0x89; /* Present, Ring 0, 64-bit TSS (Available) */
    tss_desc->granularity = ((limit >> 16) & 0x0F);
    tss_desc->base_high = (base >> 24) & 0xFF;
    tss_desc->base_upper = (uint32_t)(base >> 32);
    tss_desc->reserved = 0;
}

void set_kernel_stack(uint64_t rsp0) {
    tss_entry.rsp0 = rsp0;
}

void init_gdt(void) {
    gdt_ptr.limit = sizeof(gdt_entries) - 1;
    gdt_ptr.base  = (uint64_t)(uintptr_t)&gdt_entries;

    memset(&gdt_entries, 0, sizeof(gdt_entries));
    memset(&tss_entry, 0, sizeof(tss_entry));

    /* 0x00: Null segment */
    gdt_set_gate(0, 0, 0, 0, 0);

    /* 0x08: 64-bit Kernel Code segment (L=1, D=0, DPL=0, Present=1, Exec/Read) */
    gdt_set_gate(1, 0, 0xFFFFFFFF, 0x9A, 0x20);

    /* 0x10: 64-bit Kernel Data segment (DPL=0, Present=1, Read/Write) */
    gdt_set_gate(2, 0, 0xFFFFFFFF, 0x92, 0x00);

    /* 0x18: 64-bit User Data segment (0x18 | 3 = 0x1B, DPL=3, Present=1, Read/Write) */
    gdt_set_gate(3, 0, 0xFFFFFFFF, 0xF2, 0x00);

    /* 0x20: 64-bit User Code segment (0x20 | 3 = 0x23, L=1, D=0, DPL=3, Present=1, Exec/Read) */
    gdt_set_gate(4, 0, 0xFFFFFFFF, 0xFA, 0x20);

    /* Set default kernel stack in TSS */
    tss_entry.rsp0 = (uint64_t)(uintptr_t)emergency_kernel_stack + sizeof(emergency_kernel_stack);
    tss_entry.iomap_base = sizeof(tss_entry);

    /* 0x28: 64-bit TSS occupies two 8-byte descriptors (indices 5 & 6) */
    write_tss64(5, (uint64_t)(uintptr_t)&tss_entry, sizeof(tss_entry) - 1);

    gdt_flush((uint64_t)(uintptr_t)&gdt_ptr);
    tss_flush();

    printk("[VOLTRA KERNEL] 64-Bit Global Descriptor Table (GDT) & TSS Initialized.\n");
}
