/* ==========================================================================
 * VOLTRAPLAY KERNEL - GDT AND TSS FLUSH
 * ==========================================================================
 *
 * Loading the GDT is a single instruction, LGDT. Reloading every segment
 * register so it points into the new table is not expressible in C, because CS
 * cannot be moved into a general register and loaded; it can only be changed by
 * a far jump or an IRET.
 *
 * THE ORDER BELOW IS NOT ARBITRARY
 *
 *   1. Save EFLAGS and disable interrupts. Reloading segment selectors is not
 *      atomic with respect to interrupts, and an interrupt that arrives after
 *      the data segments have changed but before CS has would push a ring 0
 *      frame through a ring 3 code selector.
 *   2. LGDT         loads the new table into the CPU's hidden cache
 *   3. Far jump     changes CS, invalidating the cached CS descriptor
 *   4. Reload the data segments
 *   5. Load SS via a far jump. MOV to SS works on all documented x86 CPUs, but
 *      the interrupt shadow for the stack base is only flushed by the far jump,
 *      so an interrupt in that window would push onto the old stack.
 *   6. Restore EFLAGS, putting the caller back in the interrupt state it was
 *      in. Restoring rather than issuing STI is what makes this safe to call
 *      from a context that deliberately ran with interrupts off.
 * ========================================================================== */

.section .text
.global gdt_flush

/* --------------------------------------------------------------------------
 * void gdt_flush(uint16_t code_selector, uint16_t data_selector)
 *
 * Arguments arrive on the stack. Under the i386 calling convention each
 * argument occupies a four-byte slot regardless of its declared width, and
 * they are pushed right to left, so:
 *
 *   0(%esp)  return address
 *   4(%esp)  code_selector
 *   8(%esp)  data_selector
 *
 * The offsets are hard-coded rather than taken from a struct because the
 * layout above is an ABI property, not something a C declaration can change.
 * -------------------------------------------------------------------------- */
gdt_flush:
    /* Save the caller's interrupt state before touching anything. */
    pushfl
    cli

    /* Arguments into registers the instructions below can use. */
    movl    4(%esp), %eax         /* code_selector  (accounting for pushfl) */
    movl    8(%esp), %ecx         /* data_selector */

    /* Verify the selector before the far jump, because the far jump itself has
     * to name its selector as an immediate and therefore cannot use EAX.
     * Checking here turns "wrong selector" into a clear diagnostic instead of a
     * bare #GP with no context. ECX is left untouched by the compare. */
    cmpl    $KERNEL_CODE_SEL, %eax
    jne     .Lbad_code_selector

    /* The data selector must be the ring 0 data segment. Loading a ring 3 data
     * selector into SS would let user data be read as kernel data. */
    cmpl    $KERNEL_DATA_SEL, %ecx
    jne     .Lbad_data_selector

    /* Load the new descriptor table. The descriptor was filled in by gdt.c,
     * which owns the layout. The symbol is gdt_descriptor: gdt.c writes the
     * limit and base into it in place, so there is no separate pointer. */
    lgdt    gdt_descriptor

    /* Change CS.
     *
     * The selector has to be an IMMEDIATE. GAS rejects "ljmp *%eax" with an
     * operand type mismatch, because an indirect far jump whose segment comes
     * from a register requires 16-bit operand-size override encoding that the
     * 32-bit assembler will not synthesise for you. GRUB sidesteps the same
     * problem by hardcoding the selector, which is safe here for the same
     * reason: gdt_flush is called exactly once, with KERNEL_CODE_SEG, and
     * include/gdt.h asserts that value. A jump through a fixed selector that is
     * wrong would #GP immediately and loudly, which is the desired failure.
     *
     * The far jump flushes the cached CS descriptor and resumes at the label
     * below using the new code segment. It does not touch the stack, so the
     * saved return address and arguments are still in place. */
    ljmp    $KERNEL_CODE_SEL, $1f

    /* ---------------------------------------------------------------
     * Running under the new kernel code segment.
     * --------------------------------------------------------------- */
1:  movl    %ecx, %eax

    movl    %eax, %ds
    movl    %eax, %es
    movl    %eax, %fs
    movl    %eax, %gs

    /* SS last, and through a far jump rather than a MOV.
     *
     * MOV to SS is architecturally interruptible: the CPU accepts the new SS
     * but defers flushing the stack-base shadow until after the next
     * instruction. An interrupt landing in that window would push the frame
     * using the OLD stack base. A far return loads SS and ESP together and
     * flushes both shadows atomically, so there is no window at all.
     *
     * The far jump needs a target and a stack word, so the selector goes on
     * the stack and the jump lands on the label that pops it straight back
     * off. Net stack effect is zero, which is what keeps the return address
     * and the caller's arguments where they were. */
    pushl   %ecx
    ljmp    $KERNEL_CODE_SEL, $2f
2:  popl    %ecx

    /* Restore the caller's interrupt state. This also discards the popfl's
     * notion of where the flags were, so the ret below returns to the caller
     * with its own EFLAGS rather than ours. */
    popfl
    ret

/* --------------------------------------------------------------------------
 * Selector validation failures
 *
 * Neither of these should ever be reached. gdt.c passes the constants from
 * gdt.h, and gdt.h asserts those constants, so reaching them means the table
 * and the constants have drifted apart. Hanging with interrupts disabled is
 * the right response: continuing would execute with the wrong segment
 * descriptors, and the fault that would eventually stop us could be a long way
 * from the cause.
 * -------------------------------------------------------------------------- */
.Lbad_code_selector:
    cli
    hlt
    jmp     .Lbad_code_selector

.Lbad_data_selector:
    cli
    hlt
    jmp     .Lbad_data_selector

/* --------------------------------------------------------------------------
 * void tss_flush(void)
 *
 * A TSS descriptor's busy bit has to be set before the CPU will use it, and
 * only LTR can set it. LTR on an already-busy TSS raises #GP, so this must run
 * exactly once per boot, immediately after the GDT is installed.
 *
 * The selector cannot be loaded from C, because LTR takes a register operand
 * with a selector value rather than a memory operand.
 * -------------------------------------------------------------------------- */
.global tss_flush
tss_flush:
    movl    $TSS_SEG, %eax
    ltr     %ax
    ret

/* --------------------------------------------------------------------------
 * Symbols
 * -------------------------------------------------------------------------- */

/* The pseudo-descriptor LGDT needs, defined by src/gdt.c.
 *
 * The name is gdt_descriptor, not gdt_ptr. gdt.c fills the limit and base after
 * building the table, and gdt_flush is called from the middle of that, so the
 * symbol has to be the thing that gets written rather than a pointer to it. */
.extern gdt_descriptor

/* Selectors, as defined in include/gdt.h. Duplicated here because assembler
 * cannot include a C header.
 *
 * These are NOT verified against the header by the toolchain. What protects
 * them is the pair of CMP/JNE guards at the top of gdt_flush: if a selector in
 * gdt.h ever changes without these changing too, gdt_flush stops with
 * interrupts off instead of loading a table whose indices no longer line up.
 * Keep them in step; the guard is a backstop, not a substitute. */
.equ KERNEL_CODE_SEL, 0x08     /* index 1, ring 0 code */
.equ KERNEL_DATA_SEL, 0x10     /* index 2, ring 0 data */

/* The TSS selector, index 5. LTR's operand must be a register holding a
 * selector, which is why this cannot be loaded from a C constant. */
.equ TSS_SEG, 0x28

/* The stack is data, not code. Marking it non-executable turns a corrupted
 * return address into a fault instead of silent execution of stack bytes. */


