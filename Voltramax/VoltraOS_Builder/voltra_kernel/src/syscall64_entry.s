.code64
.global syscall64_entry
.global syscall64_kernel_rsp
.global syscall64_user_rsp

.section .bss
.align 16
syscall64_kernel_rsp:
    .quad 0
syscall64_user_rsp:
    .quad 0

.section .text
.extern linux_syscall_dispatcher

syscall64_entry:
    /* Swap to kernel stack */
    mov %rsp, syscall64_user_rsp(%rip)
    mov syscall64_kernel_rsp(%rip), %rsp

    /* Construct register context frame on kernel stack */
    pushq syscall64_user_rsp(%rip) /* User RSP */
    pushq %r11                     /* User RFLAGS */
    pushq %rcx                     /* User RIP */
    pushq %rbp
    pushq %rbx
    pushq %r12
    pushq %r13
    pushq %r14
    pushq %r15

    /* Push 8th and 7th arguments for SysV ABI (stack passed) */
    pushq %rsp /* 8th arg: pointer to saved registers */
    pushq %r9  /* 7th arg: user arg6 */

    /* Map user registers to SysV ABI parameters:
     * %rdi: syscall number (%rax)
     * %rsi: arg1 (%rdi)
     * %rdx: arg2 (%rsi)
     * %rcx: arg3 (%rdx)
     * %r8:  arg4 (%r10)
     * %r9:  arg5 (%r8)
     */
    mov %r8, %r9    /* arg5 */
    mov %r10, %r8   /* arg4 */
    mov %rdx, %rcx  /* arg3 */
    mov %rsi, %rdx  /* arg2 */
    mov %rdi, %rsi  /* arg1 */
    mov %rax, %rdi  /* syscall number */

    /* Enable interrupts during syscall execution */
    sti
    call linux_syscall_dispatcher
    cli

    /* Clean up the two stack arguments */
    addq $16, %rsp

    /* Return value from C function is in %rax */

    /* Restore registers */
    popq %r15
    popq %r14
    popq %r13
    popq %r12
    popq %rbx
    popq %rbp
    popq %rcx                      /* User RIP restored for sysretq */
    popq %r11                      /* User RFLAGS restored for sysretq */
    popq %rsp                      /* User RSP restored */

    /* Return to Ring 3 64-bit user mode */
    sysretq
