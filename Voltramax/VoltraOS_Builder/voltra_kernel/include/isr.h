#ifndef ISR_H
#define ISR_H

#include <stdint.h>

/* 64-bit Interrupt Register Frame */
typedef struct {
    /* General Purpose Registers pushed in reverse order */
    uint64_t r15, r14, r13, r12, r11, r10, r9, r8;
    uint64_t rbp, rdi, rsi, rdx, rcx, rbx, rax;

    /* Pushed by interrupt stub */
    uint64_t int_no;
    uint64_t err_code;

    /* Hardware pushed context in Long Mode */
    uint64_t rip;
    uint64_t cs;
    uint64_t rflags;
    uint64_t rsp;
    uint64_t ss;
} __attribute__((packed)) registers_t;

typedef registers_t registers64_t;

void isr_handler(registers_t *regs);

#endif /* ISR_H */
