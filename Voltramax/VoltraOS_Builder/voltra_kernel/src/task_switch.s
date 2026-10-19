.code64
.global perform_task_switch
perform_task_switch:
    /* SysV AMD64 ABI:
     * %rdi: pointer to current task's rsp storage (uint64_t*)
     * %rsi: next task's rsp value (uint64_t)
     */

    /* Save callee-saved registers of current thread */
    pushq %rbx
    pushq %rbp
    pushq %r12
    pushq %r13
    pushq %r14
    pushq %r15

    /* Save current stack pointer into current task's descriptor */
    movq %rsp, (%rdi)

    /* Switch CPU stack pointer to new task */
    movq %rsi, %rsp

    /* Restore callee-saved registers of new task */
    popq %r15
    popq %r14
    popq %r13
    popq %r12
    popq %rbp
    popq %rbx

    ret
