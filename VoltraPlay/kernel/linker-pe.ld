/* ==========================================================================
 * VOLTRAPLAY KERNEL - PE/COFF LINKER SCRIPT (flat bootable image)
 * ==========================================================================
 *
 * This is the counterpart to linker.ld for the build path where the only
 * available linker is GNU ld configured for PE/COFF (i386pe) rather than ELF.
 * It produces the same image as the ELF path: a contiguous blob whose first
 * byte lives at physical 0x00100000, with the multiboot header first, then the
 * code, and BSS reserved at the end.
 *
 * HOW THE FLAT BINARY IS PRODUCED
 *
 *   ld -m i386pe -T linker-pe.ld -o kernel.exe *.o
 *   objcopy -O binary kernel.exe kernel.bin
 *
 * objcopy -O binary emits the loadable sections in address order starting at
 * the lowest section VMA, so because the first assignment below is
 * ". = 0x00100000", byte zero of kernel.bin corresponds to physical 0x00100000.
 * The bootloader therefore copies kernel.bin to 0x00100000 verbatim and jumps
 * to the entry symbol; no relocation is needed, which is the whole reason the
 * link address is pinned rather than left to the linker.
 *
 * WHY THE MULTIBOOT HEADER IS FIRST
 *
 * boot.S puts the GRUB multiboot1 header in its own section so it can be placed
 * at the very start of the image. GRUB requires the header to appear in the
 * first 8 KB of the file; placing it first makes that true by construction
 * rather than by hoping the linker kept .text small.
 *
 * The image this script produces is also bootable by our own ISO bootloader,
 * which does not read the multiboot header at all - it jumps straight to the
 * entry symbol.
 * ========================================================================== */

ENTRY(_start)

SECTIONS
{
    /* The load address. See linker.ld for why 1 MB and why it is fixed. */
    . = 0x00100000;

    /* Multiboot header. KEEP so --gc-sections (if ever enabled) cannot drop
     * it: nothing references it, so a garbage collector would otherwise
     * discard the very thing the firmware looks for. */
    .multiboot ALIGN(4) :
    {
        KEEP(*(.multiboot))
    }

    /* Executable code. boot.S's _start lands here, and the bootloader is told
     * its address at link time rather than assuming it is the first byte. */
    .text ALIGN(4096) :
    {
        *(.text)
        *(.text.*)
    }

    /* Read-only data. PE names it .rdata; ELF names it .rodata. Both are
     * listed so this script survives a compiler that emits either spelling. */
    .rodata ALIGN(4096) :
    {
        *(.rodata)
        *(.rodata.*)
        *(.rdata)
        *(.rdata.*)
    }

    /* Initialised writable data. */
    .data ALIGN(4096) :
    {
        *(.data)
        *(.data.*)
    }

    /* The zero-initialised region. boot.S zeroes bss_start..bss_end by address,
     * so these two symbols are the contract between this script and the boot
     * assembly. They must bracket exactly the bytes that need clearing. */
    bss_start = .;
    .bss ALIGN(4096) :
    {
        *(.bss)
        *(.bss.*)
        *(COMMON)
    }
    bss_end = .;

    /* The kernel stack. boot.S points ESP at stack_top and the 64 KB below it
     * is memory, not file content: the linker advances the location counter so
     * the symbol exists, but nothing is emitted for it, which is why the stack
     * costs no image size. */
    . = ALIGN(16);
    stack_bottom = .;
    . += 0x10000;
    stack_top = .;

    /* Everything the freestanding build does not want in the image. Unwind and
     * debug information cost size and nothing reads them at boot. */
    /DISCARD/ :
    {
        *(.eh_frame)
        *(.eh_frame_hdr)
        *(.comment)
        *(.note*)
        *(.debug*)
    }
}
