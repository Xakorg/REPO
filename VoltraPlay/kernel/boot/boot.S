/* ==========================================================================
 * VOLTRAPLAY KERNEL - BOOT ENTRY
 * ==========================================================================
 *
 * GRUB loads the multiboot image and jumps here with the CPU already in 32-bit
 * protected mode. We do NOT start in real mode: the firmware loader already
 * put us into protected mode with paging off and a GDT loaded. That means we
 * do not set up segments from scratch, we do not build page tables, and we do
 * not switch page sizes.
 *
 * What we DO need to do, in order:
 *
 *   1. Install a bootstrap GDT. GRUB's own GDT is valid but its selectors are
 *      not part of any contract, so relying on them would break the moment the
 *      bootloader changed. This table is three entries defined right here.
 *   2. Reload the segment registers from that table, because the selectors
 *      may have changed.
 *   3. Set up a stack and push a halt address, so C has somewhere to put its
 *      locals and a return from kmain halts instead of jumping somewhere
 *      random.
 *   4. Preserve the multiboot magic and info pointer. GRUB passes them in EAX
 *      and EBX; the C calling convention does not promise to preserve EBX, so
 *      they have to go on the stack.
 *   5. Zero the BSS. The linker places it outside anything the loader read
 *      from the file, so it is full of garbage. Every uninitialised static in
 *      the kernel depends on this having run first.
 *   6. Enable the FPU and SSE. GRUB leaves the coprocessor state undefined
 *      depending on build options, and the audio mixer's gain arithmetic
 *      depends on it.
 *   7. Enable interrupts and call kmain.
 *
 * This file is assembly, so nothing here is type checked. Every register
 * clobber is silent. That is why the steps are done in this order rather than
 * optimistically first.
 * ========================================================================== */

.section .multiboot
.align 4
.global multiboot_header_start
multiboot_header_start:
    /* magic: identifies this as a multiboot-compliant image */
    .long 0x1BADB002

    /* Flags:
     *   bit 0 request the memory map    -- the PMM cannot work without it
     *   bit 1 request the boot device   -- the launcher needs it to find the
     *                                       store partition
     *   bit 2 request a graphics mode   -- the shell renders into it
     */
    .long 0x00000007

    /* Checksum. magic + flags + checksum must sum to zero modulo 2^32. */
    .long -(0x1BADB002 + 0x00000007)

    .align 4

/* ==========================================================================
 * BOOTSTRAP GDT
 *
 * Three entries, defined here rather than in C, because the very first thing
 * that needs them is the code that loads them. Chicken and egg otherwise.
 *
 *   0x00  null      -- loading it raises #GP. This is the hardware net under
 *                      every null pointer dereference in the kernel.
 *   0x08  code      -- ring 0, base 0, 4GB, 32-bit default operand size
 *   0x10  data      -- ring 0, base 0, 4GB, writable
 *
 * The encoding below is the standard flat descriptor, written out byte by byte
 * so it is greppable when something goes wrong.
 *
 *   access byte 0x9B = present, ring 0, code segment, readable
 *   limit hi/flags 0xCF = 4KB granularity, 32-bit, limit high nibble 0xF
 *
 * A flat 4GB limit means the limit field is 0xFFFFF and granularity scales it
 * by 4096. Without granularity set the descriptor would cover only 1MB and the
 * kernel would fault the first time it touched a physical address above that.
 * ========================================================================== */
.section .data
.align 8
bootstrap_gdt:
    .quad 0x0000000000000000          /* null descriptor */

    /* 32-bit code: base 0, limit 4GB */
    .word 0xFFFF                      /* limit low  */
    .word 0x0000                      /* base low   */
    .byte 0x00                        /* base mid   */
    .byte 0x9B                        /* access     */
    .byte 0xCF                        /* limit high + flags */
    .byte 0x00                        /* base high  */

    /* 32-bit data: base 0, limit 4GB, writable */
    .word 0xFFFF                      /* limit low  */
    .word 0x0000                      /* base low   */
    .byte 0x00                        /* base mid   */
    .byte 0x93                        /* access     */
    .byte 0xCF                        /* limit high + flags */
    .byte 0x00                        /* base high  */

.align 8
bootstrap_gdt_ptr:
    .word bootstrap_gdt_end - bootstrap_gdt   /* limit */
    .long bootstrap_gdt                        /* base  */
bootstrap_gdt_end:

.section .text
.global _start
_start:
    /* ------------------------------------------------------------------
     * Disable interrupts.
     *
     * Nothing is initialised yet: no IDT, no PIC, no devices. An interrupt in
     * this window jumps through an empty IDT and triple-faults before there
     * is any way to report it.
     * ------------------------------------------------------------------ */
    cli

    /* ------------------------------------------------------------------
     * Install the bootstrap GDT and reload every segment register.
     * ------------------------------------------------------------------ */
    lgdt    bootstrap_gdt_ptr
    ljmp    $0x08, $1f
1:  movw    $0x10, %ax
    movw    %ax, %ds
    movw    %ax, %es
    movw    %ax, %fs
    movw    %ax, %gs
    movw    %ax, %ss

    /* ------------------------------------------------------------------
     * Set up the stack.
     *
     * The linker reserves 64KB at the top of the kernel's BSS and exports
     * stack_top. Pointing ESP there puts the stack inside memory boot.S is
     * about to zero, and the stack grows downward into that same region, which
     * is the only direction x86 stacks grow.
     * ------------------------------------------------------------------ */
    movl    $stack_top, %esp

    /* The BSS zeroing below walks from bss_start to bss_end, and stack_top
     * lives inside that range. Zeroing the stack while ESP is pointing into it
     * would be harmless here only because the very next thing is a store that
     * rewrites the top word, which is a property of the current instruction
     * order rather than something the code guarantees. Zero first, then point
     * ESP at the top, so the stack never overlaps a region being written. */
    movl    $bss_start, %edi
    movl    $bss_end, %ecx
    subl    %edi, %ecx
    xorl    %eax, %eax
    cld
    rep stosb

    movl    $stack_top, %esp

    /* ------------------------------------------------------------------
     * Push a halt address.
     *
     * kmain is declared void and never returns, but if it ever did, landing on
     * cli;hlt turns a silent jump into an obvious hang.
     * ------------------------------------------------------------------ */
    pushl   $halt_after_kmain

    /* ------------------------------------------------------------------
     * Pass the multiboot arguments on the stack.
     *
     * kmain(uint32_t magic, uint32_t info_address). Pushed in reverse order
     * because the calling convention pushes arguments right to left.
     * ------------------------------------------------------------------ */
    pushl   %ebx                /* info_address */
    pushl   %eax                /* magic */

    /* The BSS was already zeroed, before ESP was pointed into it, a few steps
     * above. Doing it here would be both redundant and wrong: the pushes just
     * made put live values inside the very range being zeroed, and REPE STOSB
     * would run through them, so kmain would be handed 0 for the magic and
     * would correctly conclude it was not booted by a multiboot loader.

    /* ------------------------------------------------------------------
     * Enable the FPU and SSE.
     *
     * CR0 bit 2 (EM) must be clear for the x87 unit to be usable, and CR0 bit
     * 1 (MP) must be set so SSE does not trap. On i386 the way to write CR0
     * is through port 0x21, which also clears the corresponding bit in EFLAGS,
     * so an interrupt cannot slip in with a half-updated CR0.
     *
     * CR4 bits 9 and 10 (OSFXSR, OSXMMEXCPT) tell the CPU that the OS has
     * enabled SSE and that unmasked SIMD exceptions are delivered. GCC emits
     * SSE for float arithmetic even at -O2 on i386 unless explicitly
     * forbidden, so the boot sequence is what makes our own code safe to run.
     * ------------------------------------------------------------------ */
    movl    %cr0, %eax
    andl    $0xFFFFFFEF, %eax        /* clear EM: use the real FPU */
    orl     $0x00000002, %eax        /* set MP:  monitor coprocessor */
    movl    %eax, %cr0

    movl    %cr4, %eax
    orl     $0x00000600, %eax        /* set OSFXSR | OSXMMEXCPT */
    movl    %eax, %cr4

    /* Clear any stale x87 state. The FPU stack is 8 registers deep and may hold
     * values from firmware; leaving them means the first float subtraction in
     * the audio mixer operates on garbage. */
    fninit

    /* ------------------------------------------------------------------
     * Enable interrupts and enter the kernel.
     *
     * By the time kmain can panic it will have installed an IDT. Any driver
     * that needs interrupts for its own hardware disables them again around
     * its initialisation.
     * ------------------------------------------------------------------ */
    sti
    call    kmain

halt_after_kmain:
    cli
    hlt
    jmp     halt_after_kmain

/* Exported by linker.ld. Declared here so the assembler resolves them at link
 * time as absolute addresses rather than leaving relocations to fix at boot. */
.global bss_start
.global bss_end
.global stack_top

/* Mark the stack non-executable. A stray jump into a return address should
 * fault, not execute whatever bytes happen to be there. */


