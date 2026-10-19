#include "syscall.h"
#include "linux_syscall.h"
#include "graphics.h"
#include "font.h"

// Master Interrupt 0x80 System Call Dispatcher (Legacy & Voltra Native)
void syscall_handler(registers_t *regs) {
    if (regs->rax == 1 && regs->rdx == 0 && regs->rsi == 0) {
        // Native Voltra Print Syscall: sys_print(str, x, y, color)
        char* str = (char*)regs->rbx;
        uint32_t x = (uint32_t)regs->rcx;
        uint32_t y = (uint32_t)regs->rdx;
        uint32_t color = (uint32_t)regs->rsi;
        draw_string(str, x, y, color, 0);
        regs->rax = 0;
        return;
    }

    // Forward to unified Linux syscall engine!
    regs->rax = (uint64_t)linux_syscall_dispatcher(
        regs->rax, regs->rbx, regs->rcx, regs->rdx, regs->rsi, regs->rdi, regs->rbp, regs
    );
}
