/* ==========================================================================
 * VOLTRAPLAY KERNEL - LINKER SCRIPT
 * ==========================================================================
 *
 * This script decides where every byte of the kernel ends up in physical
 * memory. There is no dynamic loader, so this is the entire memory map.
 *
 * WHY 1MB
 * GRUB loads a multiboot1 image at or above 1MB. We pin the kernel there so
 * the address is fixed and known at compile time, which means the kernel can
 * identity-map the low 4MB without a relocation pass. If the kernel were
 * loaded at an arbitrary address every pointer constant in the binary would
 * be wrong.
 *
 * WHY NOT ABOVE 1MB
 * Memory above 1MB is where the multiboot info structure and the framebuffer
 * live. Putting the kernel there too invites a collision that would only
 * appear on machines with unusual memory layouts, which is exactly the kind of
 * bug that only shows up on a customer's device.
 *
 * THE LAYOUT
 *
 *   0x00000000 - 0x000FFFFF   Real-mode IVT, BIOS data area, EBDA
 *   0x00100000 - 0x001FFFFF   VoltraPlay kernel
 *     .multiboot               the 12-byte header GRUB scans for
 *     .text                    code, including the interrupt stubs
 *     .rodata                  constant data, including the font tables
 *     .data                    initialised data
 *     .bss                     zeroed at boot by boot.S
 *     stack                    reserved for the boot-time stack
 *   0x00200000 onwards         Free for the physical memory allocator
 *
 * The stack lives at the TOP of the BSS so it grows downward into BSS space
 * that boot.S has already zeroed. Putting it below instead means a deep call
 * chain could grow past its reservation and corrupt whatever is underneath.
 * ========================================================================== */

/* Start of the kernel. 1MB, 16-byte aligned so the multiboot header inside
 * the image satisfies GRUB's 8KB alignment requirement. */
ENTRY(_start)

SECTIONS
{
    . = 0x00100000;

    /* GRUB scans the first 8KB of the file for this. It must be page
     * aligned within the first 32KB. Putting it in its own section first
     * guarantees the linker cannot move it into the middle of the image. */
    .multiboot ALIGN(8) :
    {
        KEEP(*(.multiboot))
    }

    .text ALIGN(4096) :
    {
        *(.text)
        *(.text.*)
    }

    .rodata ALIGN(4096) :
    {
        *(.rodata)
        *(.rodata.*)
    }

    .data ALIGN(4096) :
    {
        *(.data)
        *(.data.*)
    }

    /* The BSS is not stored in the file. The linker records where it starts
     * and ends, and boot.S zeroes the whole range before calling kmain.
     * Aligning to 4KB means the PMM can hand the BSS to the allocator as
     * whole pages without it having to special-case a partial first page. */
    .bss ALIGN(4096) :
    {
        bss_start = .;
        *(.bss)
        *(.bss.*)
        *(COMMON)
        . = ALIGN(4096);
        bss_end = .;
    }

    /* The boot-time stack.
     *
     * 64KB is generous for kernel code that is not yet running tasks, and it
     * is the point of no return: once the task scheduler starts, each task
     * gets its own stack from the heap and this stops being used. */
    . = ALIGN(16);
    stack_bottom = .;
    . += 0x10000;
    stack_top = .;

    /* Fail the link if the kernel outgrew its reserved region. Growing into
     * the free memory above 1MB would collide with the multiboot info
     * structure and the framebuffer, which are placed there by GRUB and whose
     * addresses are only known at runtime. A link error is a much better
     * failure than a boot that works until the graphics come up. */
    ASSERT(. <= 0x00200000, "VoltraPlay kernel exceeds its 1MB-2MB window. Increase the window in linker.ld or trim the kernel.")

    /DISCARD/ :
    {
        *(.comment)
        *(.note)
        *(.eh_frame)
        *(.note.GNU-stack)
    }
}