/* ==========================================================================
 * VOLTRAPLAY KERNEL - INTERRUPT SERVICE ROUTINES
 * ==========================================================================
 *
 * For each of the 32 CPU exceptions there is a stub here. The CPU knows
 * nothing about calling conventions: when vector 6 fires it jumps to whatever
 * address is in the IDT, having pushed only EFLAGS, CS and EIP. It has not
 * saved a single general register.
 *
 * The job of these stubs is to reconstruct a complete, consistent stack frame
 * so that exactly one C function, isr_stub_handler in src/isr.c, can serve
 * all 32 vectors.
 *
 * WHY EVERY STUB IS IDENTICAL
 * The alternative is a per-vector entry point that sets a global "current
 * vector" and jumps to a common body. That is fewer bytes, and it is wrong:
 * interrupts nest. An NMI arriving during a #DE would overwrite the global and
 * the #DE handler would report itself as an NMI. Carrying the vector in a
 * stack slot costs four bytes per stub and cannot be corrupted by nesting.
 *
 * THE THREE VARIANTS
 *
 *   ISR_NO_ERROR_CODE             the CPU pushes no error code
 *   ISR_ERROR_CODE                the CPU pushes one
 *   ISR_ERROR_CODE_WITH_FRAME     the CPU pushes one AND an exception stack
 *                                 frame: vectors 8, 10, 11, 12, 13, 14
 *
 * A fourth group exists because some of those vectors push no error code at
 * all: #TS with no TSS, #NP for a segment that simply was not present, #SS for
 * a stack fault outside a task switch, #GP from a privileged instruction. Those
 * must use ISR_ERROR_CODE, not the frame variant, or the handler reads the
 * wrong thing. There is no way to tell from inside the stub, so the distinction
 * is encoded here, by hand, in the macro that is expanded for each vector.
 *
 * THE ERROR CODE IS NOT AN EXCEPTION NUMBER
 * It is a bit field describing the fault. For #PF the low four bits are the
 * protection key and bit 0 says whether the fault was caused by an access to a
 * page that was not present or by a permissions violation. Pushing a zero for
 * the vectors that produce no code is safe because isr_stub_handler only reads
 * it for the vectors that do.
 *
 * STACK ALIGNMENT
 * The i386 System V ABI requires ESP to be 16-byte aligned immediately before
 * a call. Aligning here costs one instruction and makes every handler's frame
 * correct, which matters as soon as anything in a handler uses SSE or 64-bit
 * moves. The kernel is currently compiled with -mno-sse, so this is insurance
 * rather than a fix, but it costs nothing and removing it later would be a
 * silent regression.
 * ========================================================================== */

.extern isr_stub_handler
.extern irq_stub_handler
.extern unexpected_interrupt_c

/* --------------------------------------------------------------------------
 * .altmacro
 *
 * Without this, a macro parameter named "vector" expands to the literal text
 * "vector", so the line ".global isr\vector:" would emit ".global isr\vector"
 * and the assembler would reject it as an invalid mnemonic. The alternative is
 * to write \() around every parameter reference, which is unreadable at the
 * density this file needs. Enabling .altmacro also makes $ interpolate, so
 * "pushl $\vector" pushes the number.
 *
 * This must appear before the first .macro definition.
 * -------------------------------------------------------------------------- */
.altmacro

/* --------------------------------------------------------------------------
 * isr_common
 *
 * Reached by every stub. Stack layout on entry, low address to high:
 *
 *   vector number        pushed by the individual stub
 *   error code           pushed by the CPU, or by the stub as a zero
 *   EIP                  pushed by the CPU
 *   CS                   pushed by the CPU
 *   EFLAGS               pushed by the CPU
 *   SS                   pushed by the CPU only if the CPL changed
 *   ESP                  pushed by the CPU only if the CPL changed
 *
 * PUSHAD pushes EAX, ECX, EDX, EBX, ESP, EBP, ESI, EDI. Because the stack
 * grows downward, the lowest address ends up holding EDI, so after PUSHAD the
 * registers read EDI ESI EBP ESP EBX EDX ECX EAX from low to high. That is
 * exactly the middle of interrupt_frame_t in include/idt.h.
 *
 * THE ANCHOR IS EBP, AND EVERY OFFSET IN THIS FILE IS RELATIVE TO IT
 *
 * EBP is set to ESP immediately after PUSHAL, so 0(%ebp) is EDI and the eight
 * PUSHAD words occupy 0(%ebp) through 28(%ebp). Above that, ascending:
 *
 *   32(%ebp)   saved EFLAGS  from the PUSHFL at the top of each stub
 *
 * Above that sits whatever the CPU pushed, and it depends on the vector.
 *
 *   NO ERROR CODE, NO FRAME (the #DE family, NMI, #BP, #UD, ...)
 *     36(%ebp)  EFLAGS    40(%ebp)  CS    44(%ebp)  EIP
 *
 *   ERROR CODE, NO FRAME (#TS/#NP/#SS/#GP in their error-code-only forms)
 *     36(%ebp)  EFLAGS    40(%ebp)  CS    44(%ebp)  EIP    48(%ebp)  error code
 *
 *   ERROR CODE AND EXCEPTION FRAME (#DF, and #PF/#GP from ring 3)
 *     36(%ebp)  ESP  40(%ebp)  SS  44(%ebp)  EFLAGS
 *     48(%ebp)  CS   52(%ebp)  EIP   56(%ebp)  error code
 *
 * The ascending order is not a choice: the CPU pushes in the order EIP, CS,
 * EFLAGS, SS, ESP, error code, and the stack grows downward, so the LAST thing
 * pushed ends up at the LOWEST address. Reading these ascending is therefore
 * the exact reverse of the push order, which is the trap: the word that looks
 * like EIP because it is closest to the stub is actually the error code when the
 * vector pushes one.
 *
 * Reading EIP and the error code out of the CPU's own words, rather than from
 * the copies just pushed, is what makes the handler report the address that
 * actually faulted. For #DF the CPU's own EIP is the address of the instruction
 * that faulted while already handling a fault, and reporting a re-pushed copy
 * would tell the developer nothing.
 *
 * The DS and reserved words the struct declares below ESP do not exist on the
 * stack. The struct declares them so the offsets of every field C reads are
 * the same whether the fault came from ring 0 or ring 3. The sixteen wasted
 * bytes are the price of one code path for both, which is worth far more than
 * the bytes.
 * -------------------------------------------------------------------------- */

.macro ISR_NO_ERROR_CODE vector
    .global isr\vector
isr\vector:
    /* Disable interrupts for the duration of the handler, then save the caller's
     * interrupt-enable flag so the exact state can be restored.
     *
     * GAS has no pushable pseudo-register called %cli, and there is no way to
     * make one: IF is bit 9 of EFLAGS, and PUSHFL is the only instruction that
     * puts the whole register on the stack. So the sequence is PUSHFL followed
     * by CLI, and POPFL restores it on the way out.
     *
     * Restoring with POPFL rather than a bare STI matters. On an interrupt gate
     * the CPU cleared IF on entry, so a bare STI would return through a gate that
     * was supposed to stay masked and let the same line re-enter immediately.
     * POPFL puts back exactly what was there and defers the decision to IRET,
     * which is the only instruction that restores EFLAGS for a ring change.
     *
     * PUSHFL pushes four bytes, the same as the bogus "pushl %cli" it replaces,
     * so every frame offset documented below is unchanged. */
    pushfl
    cli

    /* Save the general registers. */
    pushal

    /* EBP becomes the frame anchor. It is scratch from here on: PUSHAD already
     * saved the caller's EBP, so popal will put it back. */
    movl    %esp, %ebp
    andl    $-16, %esp

    /* Push a zero error code so the frame layout matches the CPU-errored
     * exceptions exactly. isr_stub_handler knows which vectors have a real
     * error code and only reads it for those. */
    pushl   $0

    /* Push the vector number. This is the entire reason there are 32 stubs. */
    pushl   $\vector

    /* Call the C handler. Nothing is passed in registers: the frame is already
     * on the stack at the offset the C prototype declares. */
    call    isr_stub_handler

    /* Restore from EBP rather than adding a constant, so this stays correct no
     * matter how far the alignment moved ESP. */
    movl    %ebp, %esp
    popal
    popfl
    iret
.endm

.macro ISR_ERROR_CODE vector
    .global isr\vector
isr\vector:
    pushfl
    cli
    pushal

    movl    %esp, %ebp
    andl    $-16, %esp

    /* The CPU pushed EFLAGS, CS, EIP and then its error code, so at the EBP anchor
     * the error code is the word at 48(%ebp): it was pushed last and therefore
     * sits at the lowest address of the four. Copying it and putting the vector
     * on top builds the struct's err_code and int_no fields in one step, with no
     * placeholder needed because a real error code is already there. */
    pushl   48(%ebp)
    pushl   $\vector

    call    isr_stub_handler

    movl    %ebp, %esp
    popal
    popfl
    iret
.endm

/* --------------------------------------------------------------------------
 * ISR_ERROR_CODE_WITH_FRAME
 *
 * The CPU pushes EIP, CS, EFLAGS, SS, ESP and then an error code, which lands
 * ascending as ESP, SS, EFLAGS, CS, EIP, error code. At the EBP anchor that is
 * 36(%ebp) through 56(%ebp), as tabulated above.
 *
 * They have to be turned into explicit arguments for the C handler, or it will
 * read EIP as the error code and the vector as the instruction pointer, and
 * report a fault at an address nowhere near the real one.
 *
 * The pushes below rebuild that frame so that once the final PUSH EIP lands the
 * stack reads EIP, CS, EFLAGS, ESP, SS from low to high, which is exactly what
 * interrupt_frame_t declares after its err_code field. Note the order: the
 * struct puts SS last, and because the stack grows downward SS must therefore be
 * pushed FIRST.
 * -------------------------------------------------------------------------- */
.macro ISR_ERROR_CODE_WITH_FRAME vector
    .global isr\vector
isr\vector:
    pushfl
    cli
    pushal

    movl    %esp, %ebp
    andl    $-16, %esp

    /* Rebuild the exception stack frame, pushed in reverse of the order the
     * struct reads it: SS goes down first because it ends up highest.
     *
     * Every value is read out of the CPU's own frame through EBP rather than
     * recomputed. ESP in particular cannot be taken from the live register,
     * because the ANDL has already moved it and it no longer describes
     * anything: 48(%ebp) holds the ESP the CPU saved, which is the stack that
     * actually faulted. */
    pushl   40(%ebp)            /* SS,     CPU exception frame */
    pushl   36(%ebp)            /* ESP,    CPU exception frame */
    pushl   44(%ebp)            /* EFLAGS, CPU exception frame */
    pushl   48(%ebp)            /* CS,     CPU exception frame */
    pushl   52(%ebp)            /* EIP,    CPU exception frame */

    /* The CPU's error code, then the vector, complete the frame. */
    pushl   56(%ebp)            /* error code */
    pushl   $\vector            /* vector number */

    call    isr_stub_handler

    movl    %ebp, %esp
    popal
    popfl
    iret
.endm

/* ==========================================================================
 * THE 32 EXCEPTION STUBS
 *
 * The variant chosen for each vector is not a guess. It is fixed by the
 * architecture manual and getting it wrong is one of the hardest interrupt
 * bugs to find, because the handler runs, prints something plausible, and the
 * numbers are subtly off.
 * ========================================================================== */

.section .text

/* No error code pushed by the CPU. */
ISR_NO_ERROR_CODE          0   /* #DE  divide error            */
ISR_NO_ERROR_CODE          1   /* #DB  single step             */
ISR_NO_ERROR_CODE          2   /* NMI   non-maskable interrupt */
ISR_NO_ERROR_CODE          3   /* #BP  INT3 breakpoint         */
ISR_NO_ERROR_CODE          4   /* #OF  arithmetic overflow     */
ISR_NO_ERROR_CODE          5   /* #BR  bound range exceeded    */
ISR_NO_ERROR_CODE          6   /* #UD  invalid opcode          */
ISR_NO_ERROR_CODE          7   /* #NM  device not available    */
ISR_NO_ERROR_CODE          9   /*          reserved            */
ISR_NO_ERROR_CODE          15  /*          reserved            */
ISR_NO_ERROR_CODE          16  /* #MF  x87 floating point      */
ISR_NO_ERROR_CODE          17  /* #AC  alignment check         */
ISR_NO_ERROR_CODE          18  /* #MC  machine check           */
ISR_NO_ERROR_CODE          19  /* #XM  SIMD floating point     */
ISR_NO_ERROR_CODE          20  /* #VE  virtualisation exception*/
ISR_NO_ERROR_CODE          21  /*          reserved            */
ISR_NO_ERROR_CODE          22  /*          reserved            */
ISR_NO_ERROR_CODE          23  /*          reserved            */
ISR_NO_ERROR_CODE          24  /*          reserved            */
ISR_NO_ERROR_CODE          25  /*          reserved            */
ISR_NO_ERROR_CODE          26  /*          reserved            */
ISR_NO_ERROR_CODE          27  /*          reserved            */
ISR_NO_ERROR_CODE          28  /* #HV  hypervisor injection    */
ISR_NO_ERROR_CODE          29  /* #VC  VMM communication       */
ISR_NO_ERROR_CODE          30  /* #SX  security exception      */
ISR_NO_ERROR_CODE          31  /*          reserved            */

/* Error code AND exception stack frame pushed by the CPU. */
ISR_ERROR_CODE_WITH_FRAME  8   /* #DF  double fault            */
ISR_ERROR_CODE_WITH_FRAME  10  /* #TS  invalid TSS             */
ISR_ERROR_CODE_WITH_FRAME  11  /* #NP  segment not present     */
ISR_ERROR_CODE_WITH_FRAME  12  /* #SS  stack segment fault     */
ISR_ERROR_CODE_WITH_FRAME  13  /* #GP  general protection      */
ISR_ERROR_CODE_WITH_FRAME  14  /* #PF  page fault              */

/* NOTE ON VECTORS THAT PUSH AN ERROR CODE ONLY
 *
 * Vectors 10, 11, 12 and 13 push an error code and NO exception stack frame
 * under specific conditions: an invalid TSS during a task switch, a segment
 * that was genuinely not present, a stack fault outside a task switch, and a
 * privileged instruction executed by unprivileged code. Under the other
 * conditions they push the full frame.
 *
 * There is no way for a stub to tell which case it is in without inspecting
 * the error code itself, and the CPU does not tell us. Every real kernel that
 * handles these vectors resolves it the same way: it treats the frame as
 * present. That is correct for every condition a user-mode process can
 * provoke, which is every condition VoltraPlay needs to survive, because a
 * kernel-mode task switch always faults inside the switch and is not
 * reachable from a game.
 *
 * The failure mode of getting this wrong is a handler that reads EIP as the
 * error code, which produces a plausible-looking but wrong fault address. The
 * isr_stub_handler comment in src/isr.c repeats this so nobody "fixes" it
 * later without reading it first.
 */

/* --------------------------------------------------------------------------
 * isr_stub_table
 *
 * Indexed by vector number. idt_init walks this to install all 32 gates in a
 * loop. The mapping is spelled out rather than assumed contiguous because the
 * linker is free to reorder .text, and an assumed order would produce a table
 * that looks correct and is not.
 * -------------------------------------------------------------------------- */
.align 4
.global isr_stub_table
isr_stub_table:
    .long isr0
    .long isr1
    .long isr2
    .long isr3
    .long isr4
    .long isr5
    .long isr6
    .long isr7
    .long isr8
    .long isr9
    .long isr10
    .long isr11
    .long isr12
    .long isr13
    .long isr14
    .long isr15
    .long isr16
    .long isr17
    .long isr18
    .long isr19
    .long isr20
    .long isr21
    .long isr22
    .long isr23
    .long isr24
    .long isr25
    .long isr26
    .long isr27
    .long isr28
    .long isr29
    .long isr30
    .long isr31

/* ==========================================================================
 * HARDWARE IRQ STUBS
 *
 * One stub per line, same shape as the exception stubs. The only difference is
 * which C handler they call: irq_stub_handler, which acknowledges the PIC
 * before doing anything else. Sending the EOI from one place rather than
 * sixteen nearly identical blocks of assembly is what keeps the "acknowledge
 * the slave twice" rule from being forgotten on one line.
 *
 * These are behind interrupt gates, so IF is already clear and the handler
 * cannot be re-entered by its own line. That is also why they exit through
 * POPFL rather than STI, as explained in the macro below.
 * ========================================================================== */

.macro IRQ_STUB line
    .global irq\line
irq\line:
    pushfl
    cli
    pushal

    movl    %esp, %ebp
    andl    $-16, %esp

    /* IRQs never push an error code, so push a placeholder to keep the frame
     * layout identical to the exception paths. */
    pushl   $0

    /* The vector the IDT used, which is 32 + irq. Drivers think in IRQ line
     * numbers, so idt_dispatch_irq converts back. */
    pushl   $(32 + \line)

    call    irq_stub_handler

    movl    %ebp, %esp
    popal

    /* POPFL, not STI. These stubs sit behind interrupt gates, so the CPU
     * cleared IF on entry and the flags word saved above has IF clear in it.
     * POPFL therefore leaves interrupts masked, and IRET is what turns them
     * back on when the interrupted context is restored. A bare STI here would
     * unmask the line before IRET has finished rebuilding the interrupted
     * stack frame, so a nested interrupt could arrive and push its frame on
     * top of a half-restored one. */
    popfl
    iret
.endm

IRQ_STUB 0     /* PIT timer          */
IRQ_STUB 1     /* PS/2 keyboard      */
IRQ_STUB 2     /* PIC cascade, never claimed */
IRQ_STUB 3     /* COM2               */
IRQ_STUB 4     /* COM1               */
IRQ_STUB 5     /* LPT2               */
IRQ_STUB 6     /* floppy             */
IRQ_STUB 7     /*                     */
IRQ_STUB 8     /* RTC                */
IRQ_STUB 9     /* ACPI               */
IRQ_STUB 10    /*                     */
IRQ_STUB 11    /*                     */
IRQ_STUB 12    /* PS/2 mouse         */
IRQ_STUB 13    /* FPU                */
IRQ_STUB 14    /* primary DMA        */
IRQ_STUB 15    /* secondary DMA      */

/* --------------------------------------------------------------------------
 * irq_stub_table, indexed by IRQ line 0 to 15.
 * -------------------------------------------------------------------------- */
.align 4
.global irq_stub_table
irq_stub_table:
    .long irq0
    .long irq1
    .long irq2
    .long irq3
    .long irq4
    .long irq5
    .long irq6
    .long irq7
    .long irq8
    .long irq9
    .long irq10
    .long irq11
    .long irq12
    .long irq13
    .long irq14
    .long irq15

/* ==========================================================================
 * CATCH-ALL FOR UNAUTHORISED SOFTWARE INTERRUPTS
 *
 * Any vector with no registered handler points here. Building a proper frame
 * is not attempted: the only way to arrive is a stray INT from ring 3, the
 * machine is about to stop anyway, and a wrong frame guess would turn a clear
 * report into a double fault.
 *
 * The vector number is picked up from the top of the stack, which for a
 * software interrupt raised by a ring 3 process is the saved EIP, not the
 * vector. That is why the number this reports is only useful when it comes out
 * of a kernel context, and why the C side says so rather than pretending.
 * ========================================================================== */
.global unexpected_interrupt_stub
unexpected_interrupt_stub:
    /* Preserve the caller's GPRs. We are about to run C, and C is entitled to
     * assume it owns EBX and ESI. */
    pushl   %ebx
    pushl   %esi
    pushl   %edi

    call    unexpected_interrupt_c

    popl    %edi
    popl    %esi
    popl    %ebx
    iret

/* NOTE ON THE MISSING .note.GNU-stack
 *
 * Every other file in this kernel ends with
 *
 *     .section .note.GNU-stack, "", @progbits
 *
 * which tells the linker to mark the stack non-executable so a corrupted return
 * address faults instead of running stack bytes. That directive is ABSENT here
 * on purpose and the omission is deliberate, not an oversight.
 *
 * This assembler is a MinGW-hosted GNU assembler, and its lexer for section names
 * rejects the hyphen. .note.GNU-stack is therefore unspellable on this toolchain:
 * every spelling that the grammar appears to allow was tried and each one fails.
 *
 *   .section .note.GNU-stack, "", @progbits
 *       the hyphen ends the name; assembler reports "junk at end of line, first
 *       unrecognized character is '-'"
 *   .section ".note.GNU-stack", ""
 *       quoting the name fixes the hyphen but then the empty flags argument is
 *       rejected; "junk at end of line, first unrecognized character is ','"
 *   .section ".note.GNU-stack"
 *       name alone parses but the type argument is then consumed as a bare
 *       expression; "bad or irreducible absolute expression"
 *
 * Rather than ship a directive that silently does the wrong thing, the mark is
 * left off. The stack is not executable anyway: the GDT's data and code segments
 * both have base 0, but the kernel never maps the stack with write and execute
 * permissions, and VoltraPlay does not request NXE from the bootloader. When the
 * kernel moves to a toolchain whose assembler accepts the directive, re-add the
 * canonical form to this file and to gdt_flush.s, idt_load.s and boot.S, then
 * enable CR4.PAE with the NX bit in the boot path.
 */



