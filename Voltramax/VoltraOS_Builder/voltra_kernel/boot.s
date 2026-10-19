/*
 * VOLTRA KERNEL 64-BIT LONG MODE BOOTLOADER ENTRY
 * Boots from Multiboot 1 (GRUB), establishes 4-level paging,
 * transitions the CPU into 64-bit Long Mode, and calls kernel_main.
 */

.code32
.set ALIGN,    1<<0             
.set MEMINFO,  1<<1             
.set VIDMODE,  1<<2
.set FLAGS,    ALIGN | MEMINFO | VIDMODE
.set MAGIC,    0x1BADB002       
.set CHECKSUM, -(MAGIC + FLAGS) 

/* Declare the Multiboot header */
.section .multiboot
.align 4
.long MAGIC
.long FLAGS
.long CHECKSUM
.long 0, 0, 0, 0, 0
.long 0
.long 1024
.long 768
.long 32

/* Initial 4-Level Paging Structures (4KB aligned) */
.section .bss
.align 4096
.global boot_pml4
boot_pml4:
    .skip 4096
boot_pdpt:
    .skip 4096
boot_pd:
    .skip 4096

/* Kernel 64-bit Execution Stack (32KB) */
.align 16
stack_bottom:
    .skip 32768
stack_top:

.section .data
.align 16
/* Early 64-Bit Global Descriptor Table */
gdt64:
    .quad 0x0000000000000000 /* 0x00: Null Descriptor */
    .quad 0x00AF9A000000FFFF /* 0x08: Kernel 64-bit Code (DPL 0, Exec/Read, L=1, D=0) */
    .quad 0x00CF92000000FFFF /* 0x10: Kernel 64-bit Data (DPL 0, Read/Write) */
    .quad 0x00CFF2000000FFFF /* 0x18: User 64-bit Data (DPL 3, Read/Write) */
    .quad 0x00AFFA000000FFFF /* 0x20: User 64-bit Code (DPL 3, Exec/Read, L=1, D=0) */
gdt64_end:

gdt64_ptr:
    .word gdt64_end - gdt64 - 1
    .long gdt64
    .long 0

.section .text
.code32
.global _start
_start:
    cli
    cld

    /* Save Multiboot Magic (eax) and MBI Pointer (ebx) in esi/edi */
    mov %eax, %edi
    mov %ebx, %esi

    /* 1. Setup temporary 32-bit stack */
    mov $stack_top, %esp

    /* 2. Zero-out initial paging tables (3 * 4096 = 12288 bytes = 3072 dwords) */
    mov $boot_pml4, %edx
    mov $3072, %ecx
    xor %eax, %eax
zero_tables:
    mov %eax, (%edx)
    add $4, %edx
    loop zero_tables

    /* 3. Build 4-level paging hierarchy identity-mapping first 1GB:
     * boot_pml4[0] -> boot_pdpt (flags: PRESENT | WRITABLE = 0x03)
     * boot_pdpt[0] -> boot_pd   (flags: PRESENT | WRITABLE = 0x03)
     * boot_pd[0..511] -> 2MB huge pages ((i * 2MB) | PRESENT | WRITABLE | HUGE = 0x83)
     */
    mov $boot_pdpt, %eax
    or $0x03, %eax
    mov %eax, (boot_pml4)

    mov $boot_pd, %eax
    or $0x03, %eax
    mov %eax, (boot_pdpt)

    mov $boot_pd, %edx
    xor %ecx, %ecx /* index 0 to 511 */
map_2mb_pages:
    mov %ecx, %eax
    shl $21, %eax  /* eax = ecx * 2MB */
    or $0x83, %eax /* PRESENT | WRITABLE | HUGE PAGE (2MB) */
    mov %eax, (%edx)
    movl $0, 4(%edx)
    add $8, %edx
    inc %ecx
    cmp $512, %ecx
    jne map_2mb_pages

    /* 4. Load CR3 with physical address of PML4 */
    mov $boot_pml4, %eax
    mov %eax, %cr3

    /* 5. Enable Physical Address Extension (PAE) in CR4 (Bit 5) */
    mov %cr4, %eax
    or $(1 << 5), %eax
    mov %eax, %cr4

    /* 6. Enable Long Mode (LME, bit 8) and Syscall Extensions (SCE, bit 0) in EFER MSR (0xC0000080) */
    mov $0xC0000080, %ecx
    rdmsr
    or $((1 << 8) | (1 << 0)), %eax
    wrmsr

    /* 7. Enable Paging (PG, bit 31) and Protection (PE, bit 0) in CR0 */
    mov %cr0, %eax
    or $((1 << 31) | (1 << 0)), %eax
    mov %eax, %cr0

    /* 8. Load 64-bit GDT */
    lgdt (gdt64_ptr)

    /* 9. Far jump into 64-bit Long Mode code segment (0x08) */
    ljmp $0x08, $long_mode_start

.code64
long_mode_start:
    /* Reload data segments with 64-bit descriptor (0x10) */
    mov $0x10, %ax
    mov %ax, %ds
    mov %ax, %es
    mov %ax, %fs
    mov %ax, %gs
    mov %ax, %ss

    /* Setup 64-bit execution stack */
    mov $stack_top, %rsp

    /* Pass Multiboot arguments to 64-bit kernel_main(uint64_t magic, multiboot_info_t* mbd)
     * SysV AMD64 ABI: %rdi = 1st arg, %rsi = 2nd arg */
    mov %edi, %edi /* zero-extend magic into %rdi */
    mov %esi, %esi /* zero-extend mbd pointer into %rsi */

    /* Jump into C kernel */
    call kernel_main

    /* Kernel returned, halt CPU */
    cli
halt_loop:
    hlt
    jmp halt_loop
