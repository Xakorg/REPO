/*
 * Voltra Kernel 64-Bit Long Mode Linker Script
 * Links a Multiboot-compatible ELF64 kernel binary.
 */

ENTRY(_start)

SECTIONS {
    /* Bootloaders load kernels at 1MB physical memory. */
    . = 1M;

    /* Multiboot header MUST come very early in the binary so GRUB finds it. */
    .multiboot BLOCK(4K) : ALIGN(4K) {
        *(.multiboot)
    }

    /* Executable code */
    .text BLOCK(4K) : ALIGN(4K) {
        *(.text)
        *(.text.*)
    }

    /* Read-only data (string literals, constants) */
    .rodata BLOCK(4K) : ALIGN(4K) {
        *(.rodata)
        *(.rodata.*)
    }

    /* Read-write data (initialized globals) */
    .data BLOCK(4K) : ALIGN(4K) {
        *(.data)
        *(.data.*)
    }

    /* Read-write data (uninitialized globals and stack) */
    .bss BLOCK(4K) : ALIGN(4K) {
        *(COMMON)
        *(.bss)
        *(.bss.*)
    }
}
