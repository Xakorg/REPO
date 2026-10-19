.code64

/* 
 * 64-Bit Interrupt Service Routines
 */
.macro ISR_NOERRCODE num
  .global isr\num
  isr\num:
    pushq $0        /* Dummy error code */
    pushq $\num     /* Interrupt number */
    jmp isr_common_stub
.endm

.macro ISR_ERRCODE num
  .global isr\num
  isr\num:
    /* CPU already pushed error code */
    pushq $\num     /* Interrupt number */
    jmp isr_common_stub
.endm

ISR_NOERRCODE 0
ISR_NOERRCODE 1
ISR_NOERRCODE 2
ISR_NOERRCODE 3
ISR_NOERRCODE 4
ISR_NOERRCODE 5
ISR_NOERRCODE 6
ISR_NOERRCODE 7
ISR_ERRCODE   8
ISR_NOERRCODE 9
ISR_ERRCODE   10
ISR_ERRCODE   11
ISR_ERRCODE   12
ISR_ERRCODE   13
ISR_ERRCODE   14
ISR_NOERRCODE 15
ISR_NOERRCODE 16
ISR_NOERRCODE 17
ISR_NOERRCODE 18
ISR_NOERRCODE 19
ISR_NOERRCODE 20
ISR_NOERRCODE 21
ISR_NOERRCODE 22
ISR_NOERRCODE 23
ISR_NOERRCODE 24
ISR_NOERRCODE 25
ISR_NOERRCODE 26
ISR_NOERRCODE 27
ISR_NOERRCODE 28
ISR_NOERRCODE 29
ISR_NOERRCODE 30
ISR_NOERRCODE 31

/* IRQ0 (Timer) */
.global irq0
irq0:
    pushq $0
    pushq $32
    jmp isr_common_stub

/* IRQ1 (Keyboard) */
.global irq1
irq1:
    pushq $0
    pushq $33
    jmp isr_common_stub

/* IRQ12 (PS/2 Mouse) */
.global irq12
irq12:
    pushq $0
    pushq $44
    jmp isr_common_stub

/* INT 0x80 (Legacy / 32-bit Compatibility Syscall) */
.global isr128
isr128:
    pushq $0
    pushq $128
    jmp isr_common_stub

.extern isr_handler
isr_common_stub:
    /* Save all 64-bit general-purpose registers */
    pushq %rax
    pushq %rbx
    pushq %rcx
    pushq %rdx
    pushq %rsi
    pushq %rdi
    pushq %rbp
    pushq %r8
    pushq %r9
    pushq %r10
    pushq %r11
    pushq %r12
    pushq %r13
    pushq %r14
    pushq %r15

    /* 1st argument to isr_handler(registers_t *regs) in SysV ABI is in %rdi */
    mov %rsp, %rdi
    cld
    call isr_handler

    /* Restore all registers */
    popq %r15
    popq %r14
    popq %r13
    popq %r12
    popq %r11
    popq %r10
    popq %r9
    popq %r8
    popq %rbp
    popq %rdi
    popq %rsi
    popq %rdx
    popq %rcx
    popq %rbx
    popq %rax

    /* Clean up error code and interrupt number */
    addq $16, %rsp
    iretq
