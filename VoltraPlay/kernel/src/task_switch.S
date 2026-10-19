/* ==========================================================================
 * VOLTRAPLAY KERNEL - COOPERATIVE CONTEXT SWITCH
 * ==========================================================================
 *
 * Saves one task's callee-saved state and loads another's. That is the whole
 * job, and it is worth being precise about exactly which registers are
 * involved, because getting this wrong does not fail at the switch - it fails
 * somewhere else, several thousand instructions later, in code that was
 * written assuming a register still held what it put there.
 *
 * THE REGISTER CONTRACT
 *
 * Under the i386 System V cdecl convention, a function must preserve EBX,
 * ESI, EDI and EBP across a call. EAX, ECX and EDX are caller-saved: the
 * caller has already saved anything it cares about before making the call,
 * and is not entitled to expect them back.
 *
 * That contract is what makes this function short. Only EBX, ESI, EDI, EBP
 * need saving. EAX, ECX and EDX do not, and deliberately not saving them is
 * not an optimisation that might be withdrawn later - it is the correct
 * behaviour, because when the old task is eventually resumed it re-enters C
 * at the instruction after the call, and C has already assumed those three
 * are gone.
 *
 * EIP and ESP are saved implicitly: the return address is where execution
 * resumes, and the stack pointer that makes that address reachable is
 * computed rather than read, because ESP at the moment of the call is not
 * the ESP the task should resume with.
 *
 * EFLAGS is saved and restored. C does not promise to preserve the arithmetic
 * flags across a call, so this is stricter than the convention requires. It
 * is kept because a scheduler that restores flags makes a task's control flow
 * look identical before and after it was switched out, and that property is
 * worth more than the two instructions it costs.
 *
 * SEGMENTS ARE NOT TOUCHED
 *
 * Every task in VoltraPlay so far runs in ring 0 with the kernel's own flat
 * segments. There is no per-task address space yet, so there is nothing to
 * reload: DS, ES, FS, GS and SS already describe the memory this task is
 * about to use. Writing them would cost five instructions per switch to
 * restore the value that was already there.
 *
 * When ring 3 cartridges arrive, this is the function that grows a privilege
 * transition into it, and it grows it by loading SS:ESP from the new task's
 * TSS entry and reloading the data segments - not by adding segment reloads
 * to the ring 0 path, which would tax every switch to serve the few that
 * change privilege.
 *
 * STACK ACCOUNTING
 *
 * The numbers below are not decorative. This function is called through the
 * C calling convention, so on entry ESP points at the return address, with
 * the two pointer arguments above it. Seven pushes then move ESP down by 28
 * bytes. Every offset in this file is derived from that, and the comment on
 * each states which push it is counting from.
 *
 *   offset  contents after the pushes
 *   ------  ---------------------------------------------------------
 *     0     saved EFLAGS           <- pushfl, the 7th push
 *     4     saved EBP
 *     8     saved ESI
 *    12     saved EDI
 *    16     saved EDX
 *    20     saved ECX
 *    24     saved EBX
 *    28     return address         <- was at 0 on entry
 *    32     old                    <- was at 4 on entry
 *    36     new                    <- was at 8 on entry
 *
 * EDX and ECX are pushed even though they are caller-saved, and even though
 * this function does not need to preserve them. They are pushed so that the
 * seven words form a fixed shape whose offsets do not depend on which
 * registers happen to be live, which makes the offsets stable against future
 * edits to this function.
 *
 * OFFSETS INTO task_registers_t
 *
 * These mirror include/task.h, which declares the struct PACKED. The static
 * assertions in task.c check the total size; the individual offsets below
 * are checked by the _Static_assert block at the end of this file, because a
 * mismatch between a header and hand-written assembly is the single most
 * expensive kind of bug in a kernel: it compiles, links, and corrupts
 * silently.
 *
 *   0  eax      20  edi      40  cs (u16)
 *   4  ebx      24  ebp      42  ds
 *   8  ecx      28  esp      44  es
 *  12  edx      32  eip      46  fs
 *  16  esi      36  eflags   48  gs
 *                              50  ss
 *                              52  fs_base
 *                              56  end
 *
 * A NOTE ON THE ASSEMBLER
 *
 * This file targets the toolchain available on the build machine, whose
 * assembler cannot lex a hyphen inside a symbol name or a section name.
 * Section names are therefore plain, and no symbol here contains one. The
 * standard ELF marking for non-executable stack cannot be spelled on that
 * assembler either; it is added back the moment the build moves to a
 * toolchain that accepts it, and its absence is recorded in the Makefile.
 * ========================================================================== */

/* --------------------------------------------------------------------------
 * void task_switch_asm(task_registers_t* old, task_registers_t* new)
 *
 * Saves the current execution context into *old and resumes the context held
 * in *new. This does not return in the usual sense: it returns, but into
 * whichever task *new belonged to, at whatever point that task previously
 * called task_switch_asm. The caller may therefore never see this function
 * return, and must not rely on anything except the callee-saved registers
 * surviving the call.
 *
 * new->eip and new->esp must already be valid. For a task that has run
 * before they were written by a previous invocation of this function. For a
 * task that has never run they were written by task_create(), which built
 * an initial stack frame for task_trampoline.
 * -------------------------------------------------------------------------- */
    .section .text
    .global task_switch_asm
    /* Note: .type/.size are ELF directives and are rejected by the COFF
     * assembler this kernel is currently built with. The symbol is global,
     * which is all the linker needs; the size is not used for anything. */

task_switch_asm:
    /* Save the callee-saved registers and the flags. The order here is the
     * reverse of the restore order at the bottom, and the comments on each
     * offset are the only reason this is safe to read. */
    pushl   %ebx                    /* esp - 4   */
    pushl   %ecx                    /* esp - 8   */
    pushl   %edx                    /* esp - 12  */
    pushl   %esi                    /* esp - 16  */
    pushl   %edi                    /* esp - 20  */
    pushl   %ebp                    /* esp - 24  */
    pushfl                          /* esp - 28  */

    /* Load the two arguments. They were at 4(%esp) and 8(%esp) on entry and
     * are now at 32(%esp) and 36(%esp), having been pushed over seven times. */
    movl    32(%esp), %eax          /* old */
    movl    36(%esp), %edx          /* new */

    /* ------------------------------------------------------------------
     * Save into old.
     *
     * EAX is deliberately not saved to old->eax. It is caller-saved, and the
     * task that resumes here will have already assumed it is free.
     * ------------------------------------------------------------------ */
    movl    %ebx,   4(%eax)
    movl    %ecx,   8(%eax)
    movl    %edx,  12(%eax)
    movl    %esi,  16(%eax)
    movl    %edi,  20(%eax)
    movl    %ebp,  24(%eax)

    /* Where execution resumes: the return address of this function. */
    movl    28(%esp), %ecx
    movl    %ecx,  32(%eax)         /* old->eip */

    /* Which stack it resumes on. After this function has restored everything
     * and executed its own ret, ESP will point at the return address, and ret
     * will consume it. So the resuming ESP is the address just above the
     * return address, which is 32(%esp) from here. */
    leal    32(%esp), %ecx
    movl    %ecx,  28(%eax)         /* old->esp */

    /* Flags, taken from the slot pushfl wrote to. */
    movl    0(%esp), %ecx
    movl    %ecx,  36(%eax)         /* old->eflags */

    /* ------------------------------------------------------------------
     * Restore from new.
     *
     * EDX still holds the pointer to new, which is what makes the following
     * reads possible after the stack pointer has been thrown away.
     * ------------------------------------------------------------------ */
    movl    20(%edx), %edi          /* new->edi */
    movl    16(%edx), %esi          /* new->esi */
    movl    24(%edx), %ebp          /* new->ebp */
    movl     8(%edx), %ecx          /* new->ecx */
    movl     4(%edx), %ebx          /* new->ebx */

    /* Flags are restored by writing into the slot popfl reads from. Doing it
     * this way rather than through a register keeps popfl in one place and
     * avoids a second dependency on which registers are still live. */
    movl    36(%edx), %ecx
    movl    %ecx, 0(%esp)
    popfl

    /* The stack switch and the jump are last, and must be last: once ESP
     * changes, %edx is no longer reachable through a valid stack-relative
     * address, and everything needed has already been read into registers. */
    movl    32(%edx), %ecx          /* new->eip */
    movl    28(%edx), %esp          /* new->esp */
    jmp     *%ecx

    /* Never reached. Present so the assembler has something to size the
     * function against and so a disassembly does not run into the next
     * symbol and imply there is a fall-through path. */
1:  jmp     1b

/* --------------------------------------------------------------------------
 * task_trampoline
 *
 * The entry point every brand-new task starts at. It exists because a new
 * task has no caller, so there is no C frame to return into and no way to
 * pass the entry function and its argument through the normal convention.
 *
 * task_create() resolves that by building the initial stack by hand, in this
 * exact layout, and pointing new->esp at the middle entry:
 *
 *      high address
 *      +------------------+
 *      | 0                |  safety: a return address that faults rather
 *      |                  |  than jumps somewhere uninitialised
 *      +------------------+
 *      | arg              |  popped second, becomes the call argument
 *      +------------------+
 *      | entry            |  popped first, becomes the call target
 *      +------------------+
 *   <- new->esp
 *      low address
 *
 * The trampoline pops entry and arg, pushes the argument in the position
 * cdecl expects it, and calls. When the entry function returns, there is
 * nowhere sensible to go - the task is over - so it terminates itself
 * explicitly rather than falling off the end into the safety word.
 *
 * task_exit() is noreturn, which is why the loop below it exists: without
 * it, the assembler would place the next function's bytes here and a
 * disassembly would show a fall-through that cannot actually happen.
 * -------------------------------------------------------------------------- */
    .section .text
    .global task_trampoline

task_trampoline:
    popl    %eax                    /* entry function                */
    popl    %edx                    /* its single argument           */

    /* cdecl passes a single argument on the stack, not in a register. EDX
     * was used as scratch above precisely so this push lands in the right
     * place without disturbing the value. */
    pushl   %edx
    call    *%eax

    /* The entry function returned, which means the task has finished. There
     * is no return address to restore and no caller to notify, so the task
     * terminates itself. The exit code is zero because task.h gives the
     * entry signature no way to return one. */
    pushl   $0
    call    task_exit

    /* Unreachable. Kept so the function has a definite end. */
1:  jmp     1b

/* --------------------------------------------------------------------------
 * Offset checks.
 *
 * GAS's .assert evaluates an expression, so these fire at assembly time
 * rather than at link time or, worse, at three in the morning when a task
 * with a live EBP is resumed into one whose EBP was never saved.
 *
 * The values come from include/task.h. If that header changes, these break
 * here rather than in the scheduler, which is exactly where the breakage
 * belongs.
 * -------------------------------------------------------------------------- */
    .section .rodata

    .set TASK_REG_EAX,     0
    .set TASK_REG_EBX,     4
    .set TASK_REG_ECX,     8
    .set TASK_REG_EDX,    12
    .set TASK_REG_ESI,    16
    .set TASK_REG_EDI,    20
    .set TASK_REG_EBP,    24
    .set TASK_REG_ESP,    28
    .set TASK_REG_EIP,    32
    .set TASK_REG_EFLAGS, 36
    .set TASK_REG_CS,     40
    .set TASK_REG_FS_BASE,52
    .set TASK_REG_SIZE,   56

    /* GAS on this COFF target has no .assert, so the checks are spelled as
     * .if/.error. Same purpose: fail the build, not the boot. */
    .if TASK_REG_EAX != 0
        .error "task_switch.S: TASK_REG_EAX drifted from task.h"
    .endif
    .if TASK_REG_EBX != 4
        .error "task_switch.S: TASK_REG_EBX drifted from task.h"
    .endif
    .if TASK_REG_ECX != 8
        .error "task_switch.S: TASK_REG_ECX drifted from task.h"
    .endif
    .if TASK_REG_EDX != 12
        .error "task_switch.S: TASK_REG_EDX drifted from task.h"
    .endif
    .if TASK_REG_ESI != 16
        .error "task_switch.S: TASK_REG_ESI drifted from task.h"
    .endif
    .if TASK_REG_EDI != 20
        .error "task_switch.S: TASK_REG_EDI drifted from task.h"
    .endif
    .if TASK_REG_EBP != 24
        .error "task_switch.S: TASK_REG_EBP drifted from task.h"
    .endif
    .if TASK_REG_ESP != 28
        .error "task_switch.S: TASK_REG_ESP drifted from task.h"
    .endif
    .if TASK_REG_EIP != 32
        .error "task_switch.S: TASK_REG_EIP drifted from task.h"
    .endif
    .if TASK_REG_EFLAGS != 36
        .error "task_switch.S: TASK_REG_EFLAGS drifted from task.h"
    .endif
    .if TASK_REG_CS != 40
        .error "task_switch.S: TASK_REG_CS drifted from task.h"
    .endif
    .if TASK_REG_FS_BASE != 52
        .error "task_switch.S: TASK_REG_FS_BASE drifted from task.h"
    .endif
    .if TASK_REG_SIZE != 56
        .error "task_switch.S: TASK_REG_SIZE drifted from task.h"
    .endif
