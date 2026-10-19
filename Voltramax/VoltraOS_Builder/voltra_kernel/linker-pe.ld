/*
 * =============================================================================
 * VoltraOS kernel - PE+ (i386pep) linker script
 * =============================================================================
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The upstream `Makefile` links the kernel with `ld -m elf_x86_64`, i.e. an
 * ELF64 image consumed by GRUB through the multiboot protocol. That is the
 * correct design for a normal Linux-style boot.
 *
 * This machine's toolchain cannot do that. Its binutils was built for MinGW
 * and therefore only offers two link emulations:
 *
 *      ld --info | grep emulations
 *          -> i386pep  i386pe
 *
 * There is no `elf_x86_64` emulation, so `ld -T linker.ld -m elf_x86_64` fails
 * immediately. Rather than abandon the build, this script drives the PE+ linker
 * (`i386pep`, the 64-bit PE/COFF sibling of the 32-bit `i386pe` VoltraPlay
 * uses) with the *same* section layout the ELF script asks for, and the build
 * then flattens the result with `objcopy -O binary`.
 *
 * The two scripts describe identical sections:
 *
 *      ELF script            this script
 *      -----------------     -------------------------------
 *      .multiboot            .multiboot     (multiboot1 header)
 *      .text                 .text          (code, incl. long-mode entry)
 *      .rodata               .rodata        (constants, strings)
 *      .data                 .data          (initialised globals, GDT64)
 *      .bss                  .bss           (paging tables, stacks, heap)
 *
 * So the *link result* is the same kernel, only expressed in a container this
 * toolchain can actually emit.
 *
 *
 * WHY 1 MB AND WHY THE FLAT IMAGE IS CORRECT
 * ------------------------------------------
 * `. = 0x00100000` pins the image at 1 MB, the address the multiboot spec
 * mandates and the address the bootloader loads the flat image to. Because the
 * link address is *pinned* rather than left to the linker, the final
 * `objcopy -O binary` produces a position-independent-from-the-loader point of
 * view: byte 0 of the flat file is virtual address 0x100000, byte N is
 * 0x100000 + N, and no relocation of any kind is needed at load time. The
 * bootloader does a plain memcpy of the image to 0x100000 and jumps to
 * `_start`.
 *
 * `objcopy -O binary` lays out sections by their *load* addresses in ascending
 * order, filling the gaps between them with zeros. With 4 KB section alignment
 * that means the flat image carries zero-fill padding between sections; the
 * image is a little larger than the sum of the section sizes, which is both
 * harmless and expected for a raw binary.
 *
 *
 * PE SPECIFIC NOTES
 * -----------------
 * PE/COFF insists on an "image base" (for i386pep, 0x140000000 by default),
 * and every section ends up at image-base + RVA. Pinning the sections at
 * 1 MB therefore sits them *below* the image base, and the linker prints a
 * series of "section ... below image base, image base not touched" warnings.
 * Those warnings are expected and harmless: a freestanding kernel is not a
 * Windows PE image and never executes under the PE loader. Nothing in the
 * kernel references the image base; the code is reached by a direct jump to
 * its pinned physical address.
 *
 * `/DISCARD/` strips the metadata the compiler emits for hosted userspace that
 * a freestanding kernel must neither carry nor unwind against:
 *   .eh_frame/.eh_frame_hdr  - DWARF unwind tables (we compile with
 *                              -fno-unwind-tables -fno-asynchronous-unwind-tables,
 *                              so these should be empty already)
 *   .pdata/.xdata            - the PE/COFF x64 unwind equivalents
 *   .note.*                  - build-id and GNU notes
 *   .comment                 - the compiler ident string
 *
 * SYMBOLS EXPORTED TO C
 * ---------------------
 *   __kernel_start  first byte of the loaded image (== 0x00100000)
 *   __bss_start     first byte of .bss   (must be zeroed before use)
 *   __bss_end       one past .bss        (the zeroing loop stops here)
 *   __kernel_end    one past the whole kernel image
 *
 * pmm/vmm can use __kernel_start/__kernel_end to reserve the kernel's own
 * physical footprint; __bss_start/__bss_end drive the early BSS clear.
 * =============================================================================
 */

ENTRY(_start)

SECTIONS
{
    /* The load address. Pinned, never relocated. 1 MB as the multiboot spec
       and our bootloader both expect. */
    . = 0x00100000;
    __kernel_start = .;

    /*
     * The multiboot1 header MUST sit within the first 8 KB of the image for a
     * multiboot-compliant loader to find it. boot.s places it in its own
     * section first in the link order, and 4 KB alignment here keeps it at the
     * very front of the flat image (offset 0), comfortably inside the window.
     *
     * KEEP() stops the linker from garbage-collecting a section that nothing
     * references - which is exactly the case for a header that is only ever
     * *read* by the bootloader, never referenced by any code.
     */
    .multiboot ALIGN(0x1000) :
    {
        KEEP(*(.multiboot))
    }

    /* Code. boot.s contributes _start (the .code32 multiboot entry and the
       .code64 long_mode_start), the C kernel contributes kernel_main and every
       driver. .text.* catches compiler-generated split sections. */
    .text ALIGN(0x1000) :
    {
        *(.text)
        *(.text .text.*)
    }

    /* Read-only data: string literals, lookup tables (font, keycode maps),
       the multiboot parsing constants. */
    .rodata ALIGN(0x1000) :
    {
        *(.rodata .rodata.*)
        *(.rodata.str1.1)
        *(.rodata.str1.4)
        *(.rodata.str1.8)
    }

    /* Initialised read-write data. boot.s puts GDT64 and its pointer here,
       which matters: the GDT is *written* during the long-mode transition
       (lgdt reads it) but must also survive as live memory afterwards. */
    .data ALIGN(0x1000) :
    {
        *(.data .data.*)
        *(.got .got.*)
        *(.data.rel.local .data.rel.*)
    }

    /*
     * Uninitialised data. This is the big one for VoltraOS: boot.s parks the
     * 3 * 4096 byte initial paging tables (PML4/PDPT/PD) and the 32 KB kernel
     * stack here, and the drivers add terminal buffers, heap, scheduler state
     * and PCI/net arenas on top.
     *
     * COMMON is where gcc places file-scope aggregates without an initialiser,
     * so it must come before the .bss contribution or objects land in the
     * wrong order.
     */
    .bss ALIGN(0x1000) :
    {
        __bss_start = .;
        *(COMMON)
        *(.bss .bss.*)
        __bss_end = .;
        . = ALIGN(0x1000);
    }

    __kernel_end = .;

    /*
     * Everything a freestanding kernel must not carry. Discarding these keeps
     * the flat image free of hosted-userspace metadata that would otherwise
     * bloat it and, for .pdata, imply a Windows unwinder the kernel does not
     * have.
     */
    /DISCARD/ :
    {
        *(.comment)
        *(.note .note.*)
        *(.eh_frame .eh_frame_hdr)
        *(.pdata .xdata)
        *(.xdata)
    }
}
