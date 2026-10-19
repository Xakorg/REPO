.code64
.global switch_to_user_mode_asm

switch_to_user_mode_asm:
    /* %rdi = entry_point, %rsi = user_stack */
    cli
    mov $0x1B, %ax
    mov %ax, %ds
    mov %ax, %es
    mov %ax, %fs
    mov %ax, %gs

    pushq $0x1B       /* SS */
    pushq %rsi        /* RSP */
    pushfq            /* RFLAGS */
    popq %rax
    orq $0x200, %rax  /* Enable Interrupts (IF) */
    pushq %rax
    pushq $0x23       /* CS */
    pushq %rdi        /* RIP */
    iretq
