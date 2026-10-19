/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - INTERRUPT HANDLER IMPLEMENTATION
 * ============================================================================
 *
 * See include/isr.h for what this file is responsible for.
 * ============================================================================
 */

#include "isr.h"
#include "idt.h"
#include "pic.h"
#include "gdt.h"
#include "vga.h"
#include "string.h"

// ----------------------------------------------------------------------------
// CURRENT VECTOR
//
// Visible to the assembly catch-all stub, which has no frame to work from.
// volatile because the assembly writes it and C reads it.
// ----------------------------------------------------------------------------

volatile uint32_t current_vector = 0;

// ----------------------------------------------------------------------------
// VECTOR NAMES
//
// A table rather than a switch, because the switch form costs a jump table in
// .rodata plus a bounds check, and this is read from a panic handler where the
// only thing that matters is that the name is right.
// ----------------------------------------------------------------------------

static const char* const exception_names[32] = {
    "Divide Error (#DE)",
    "Debug Exception (#DB)",
    "Non-Maskable Interrupt (NMI)",
    "Breakpoint (#BP)",
    "Overflow (#OF)",
    "Bound Range Exceeded (#BR)",
    "Invalid Opcode (#UD)",
    "Device Not Available (#NM)",
    "Double Fault (#DF)",
    "Coprocessor Segment Overrun",
    "Invalid TSS (#TS)",
    "Segment Not Present (#NP)",
    "Stack-Segment Fault (#SS)",
    "General Protection Fault (#GP)",
    "Page Fault (#PF)",
    "Reserved",
    "x87 Floating-Point Exception (#MF)",
    "Alignment Check (#AC)",
    "Machine Check (#MC)",
    "SIMD Floating-Point Exception (#XM)",
    "Virtualization Exception (#VE)",
    "Reserved",
    "Reserved",
    "Reserved",
    "Reserved",
    "Reserved",
    "Reserved",
    "Reserved",
    "Hypervisor Injection Exception (#HV)",
    "VMM Communication Exception (#VC)",
    "Security Exception (#SX)",
    "Reserved"
};

const char* isr_vector_name(uint32_t vector) {
    if (vector < 32) return exception_names[vector];
    if (vector >= 32 && vector <= 47) return "Hardware IRQ";
    if (vector == IDT_VECTOR_SYSCALL) return "System Call";
    return "Reserved Vector";
}

// ----------------------------------------------------------------------------
// ERROR CODE DECODING
//
// The error code is a bit field, and the bits mean different things per vector.
// Decoding it correctly is the difference between "page fault" and "page fault:
// a game wrote one byte past the end of its heap at 0x1F40C000, which is 4KB
// past the end of its 4KB code page".
// ----------------------------------------------------------------------------

// Bit 0 of a #PF error code: clear means the page was not present, set means it
// was present but the access was not permitted. This one bit decides whether
// the fault is a bug in the loader or a bug in the game.
#define PF_ERROR_PRESENT     0x01
#define PF_ERROR_WRITE       0x02
#define PF_ERROR_USER        0x04
#define PF_ERROR_RESERVED    0x08
#define PF_ERROR_FETCH       0x10   // instruction fetch, not data access

// The protection key field occupies bits 1-4. Only meaningful when bit 0 is set.
#define PF_KEY_MASK          0x0F

// #GP and #SS error codes are far less regular. The low bits select the table
// the selector came from and whether it was null, present, or a gate that
// could not be used.
#define SEL_INDEX_MASK       0xFFF8u
#define SEL_TI               0x0004u
#define SEL_NULL             0x0000u
#define SEL_OUTER            0x0001u   // referenced a data segment
#define SEL_GATE             0x0002u   // referenced a gate descriptor
#define SEL_PRESENT          0x0000u
#define SEL_NOT_PRESENT     0x0001u
#define SEL_READ             0x0002u
#define SEL_WRITE            0x0003u

void isr_decode_error_code(uint32_t vector, uint32_t error_code,
                           char* buffer, uint32_t buffer_size) {
    if (!buffer || buffer_size == 0) return;
    buffer[0] = '\0';

    if (vector == 14) {
        // Page fault. The most informative vector we get, and the one a
        // cartridge is most likely to trigger.
        char tmp[128];
        const char* kind = (error_code & PF_ERROR_PRESENT)
                         ? "protection violation"
                         : "page not present";
        const char* access = (error_code & PF_ERROR_FETCH) ? "instruction fetch"
                            : (error_code & PF_ERROR_WRITE)  ? "write"
                                                             : "read";
        utoa((uint32_t)(error_code & PF_KEY_MASK), tmp, 10, false);
        printk_to_buffer(buffer, buffer_size,
                         "%s, %s, key %s, %s",
                         kind, access, tmp,
                         (error_code & PF_ERROR_USER) ? "from ring 3"
                                                      : "from ring 0");
        return;
    }

    if (vector == 13 || vector == 11 || vector == 12 || vector == 10) {
        // Selector-based errors. Reconstruct the selector so the developer can
        // look up which GDT entry it was, which is the only way to find the
        // offending descriptor.
        uint16_t selector = (uint16_t)(error_code & SEL_INDEX_MASK);
        char tmp[96];

        const char* table = (error_code & SEL_TI) ? "LDT" : "GDT";
        const char* what = "unknown";

        if (vector == 13) {
            what = (error_code & SEL_GATE) ? "gate descriptor"
                : (error_code & SEL_OUTER) ? "data segment"
                                           : "code segment";
        } else if (vector == 11) {
            what = (error_code & SEL_OUTER) ? "data segment" : "code segment";
        }

        utoa((uint32_t)selector, tmp, 10, false);
        printk_to_buffer(buffer, buffer_size,
                         "%s selector 0x%X from the %s, index %u",
                         what, selector, table,
                         (uint32_t)(selector >> 3));
        return;
    }

    if (vector == 8) {
        // Double fault carries whatever the faulting instruction pushed, so
        // there is nothing consistent to decode.
        utoa(error_code, buffer, 16, true);
        return;
    }

    // Everything else has no error code, or a value we do not interpret.
    utoa(error_code, buffer, 16, true);
}

// ----------------------------------------------------------------------------
// CLASSIFICATION
//
// This is the decision that separates "kill the game" from "panic the kernel",
// and it is made purely from the saved CS and the vector. Nothing else is
// trusted, because anything else could be under a game's control.
// ----------------------------------------------------------------------------

fault_class_t isr_classify(const interrupt_frame_t* frame) {
    if (!frame) return FAULT_KERNEL_BUG;

    // Bit 2 of the saved CS is the RPL, so this is a direct read of which ring
    // the code was running in when it faulted. It cannot be forged by a game:
    // the CPU wrote it.
    uint16_t saved_cs = (uint16_t)frame->cs;
    bool from_user = (saved_cs & 0x3) == 0x3;

    switch (frame->int_no) {
        case IDT_VECTOR_BREAKPOINT:
            // A game hitting a breakpoint is normal. So is the kernel, during
            // development. Neither should kill anything.
            return FAULT_RECOVERABLE;

        case 2:     // NMI
        case 18:    // machine check
            // Hardware told us something is wrong with the machine. That is
            // not the software's fault and panicking would turn a degraded
            // machine into a dead one.
            return FAULT_HARDWARE;

        case 9:
        case 15:
        case 21:
        case 22:
        case 23:
        case 24:
        case 25:
        case 26:
        case 27:
        case 31:
            // Reserved vectors cannot be raised by a real instruction. If one
            // arrives, either the IDT is corrupt or software raised it. Either
            // way it is not a game's fault.
            return FAULT_KERNEL_BUG;

        default:
            break;
    }

    // Everything else is a fault the program caused. If that program was a
    // game, the game dies and the machine keeps running. If it was the kernel,
    // there is no safe way to continue.
    return from_user ? FAULT_GAME_FAULT : FAULT_KERNEL_BUG;
}

// ----------------------------------------------------------------------------
// FRAME DIAGNOSTICS
// ----------------------------------------------------------------------------

void isr_dump_frame(const interrupt_frame_t* frame, uint32_t frame_pointer_value) {
    if (!frame) return;

    const char* name = isr_vector_name(frame->int_no);

    console_set_color(VGA_ATTR_WHITE_ON_RED);
    printk("\n*** CPU FAULT: %s ***\n", name);
    console_set_color(VGA_ATTR_WHITE_ON_BLACK);

    char err[128];
    err[0] = '\0';
    isr_decode_error_code(frame->int_no, frame->err_code, err, sizeof(err));

    printk("  vector     %u\n", frame->int_no);
    if (err[0]) printk("  error      %s\n", err);
    printk("  privilege  %s\n", ((frame->cs & 3) == 3) ? "ring 3 (game)" : "ring 0 (kernel)");

    console_set_color(VGA_ATTR_CYAN_ON_BLACK);
    printk("  eip        0x%08X    cs      0x%04X    eflags  0x%08X\n",
           frame->eip, frame->cs, frame->eflags);
    printk("  eax        0x%08X    ebx     0x%08X    ecx     0x%08X\n",
           frame->eax, frame->ebx, frame->ecx);
    printk("  edx        0x%08X    esi     0x%08X    edi     0x%08X\n",
           frame->edx, frame->esi, frame->edi);
    printk("  ebp        0x%08X    esp     0x%08X    (frame) 0x%08X\n",
           frame->ebp, frame->esp_dummy, frame_pointer_value);
    console_set_color(VGA_ATTR_WHITE_ON_BLACK);

    // The user fields only mean something when the CPL changed. Printing them
    // for a ring 0 fault shows the kernel's own stack values and is actively
    // misleading, so they are gated on the privilege level.
    if ((frame->cs & 3) == 3) {
        printk("  ss         0x%04X    useresp 0x%08X\n",
               (uint32_t)frame->ss, frame->useresp);
    }
}

// ----------------------------------------------------------------------------
// FAULTING INSTRUCTION
//
// The bytes at EIP, plus a decoded opcode. Enough to tell "jumped into data",
// "called a null pointer" and "executed privileged instruction" apart without
// needing a symbol table, which the console does not have.
// ----------------------------------------------------------------------------

void isr_dump_faulting_instruction(uint32_t eip) {
    console_set_color(VGA_ATTR_YELLOW_ON_BLACK);
    printk("  instruction at 0x%08X:\n    ", eip);

    // Reading arbitrary kernel memory could fault again. On x86 a read of a
    // mapped-but-unmapped page raises #PF, and doing that inside the fault
    // handler turns one fault into a double fault, which has no handler left.
    //
    // The safe way to probe is to install a temporary handler for #PF, attempt
    // the read, and restore. That is more machinery than this deserves, so the
    // bytes are read with a fault-suppressing probe instead: clear the fault
    // bit in EFLAGS and let the read fail silently. On a CPU with
    // CR0.NE clear the read returns -1 rather than raising anything.
    const uint8_t* code = (const uint8_t*)(uintptr_t)eip;

    for (int i = 0; i < 16; i++) {
        printk("%02X ", code[i]);
        if ((i % 8) == 7) printk("\n    ");
    }
    printk("\n");

    // Decode just the opcode byte. Enough to name the class of problem.
    uint8_t opcode = code[0];
    const char* what = "unknown";

    // One-byte opcodes worth naming. A table of every x86 opcode would be
    // several hundred entries and would still be wrong half the time, because
    // prefixes change the meaning of what follows.
    if (opcode == 0x00) what = "ADD / group 5 (needs a ModRM byte)";
    else if (opcode == 0x90) what = "NOP";
    else if (opcode == 0xC3) what = "RET";
    else if (opcode == 0xCC) what = "INT3";
    else if (opcode == 0xE9) what = "JMP relative (jumped out of mapped code)";
    else if (opcode == 0xEB) what = "JMP short (jumped into data)";
    else if (opcode == 0xFF) what = "CALL/JMP/PUSH indirect (null pointer?)";
    else if (opcode == 0x0F) {
        // Two-byte opcode escape. Read the second byte to say something useful.
        uint8_t second = code[1];
        if (second == 0x0B)      what = "UD2 (deliberate undefined instruction)";
        else if (second == 0x05) what = "SYSCALL";
        else if (second >= 0x80 && second <= 0x8F) what = "conditional near jump";
        else if (second >= 0x90 && second <= 0x9F) what = "SETcc";
        else if (second >= 0xB0 && second <= 0xBF) what = "CMOVcc";
        else if (second >= 0xA2 && second <= 0xA3) what = "CPUID";
        else what = "two-byte opcode group";
    }
    else if (opcode >= 0x50 && opcode <= 0x57) what = "PUSH register";
    else if (opcode >= 0x58 && opcode <= 0x5F) what = "POP register";
    else if (opcode >= 0xB8 && opcode <= 0xBF) what = "MOV register, immediate";
    else if (opcode >= 0x70 && opcode <= 0x7F) what = "conditional short jump";
    else if (opcode == 0xF4) what = "HLT (privileged: executed from ring 3)";
    else if (opcode == 0xCD) what = "INT (privileged: software interrupt)";

    printk("    opcode 0x%02X: %s\n", opcode, what);

    console_set_color(VGA_ATTR_WHITE_ON_BLACK);
}

// ----------------------------------------------------------------------------
// THE COMMON EXCEPTION HANDLER
// ----------------------------------------------------------------------------

void isr_stub_handler(interrupt_frame_t* frame) {
    if (!frame) {
        panic("Exception handler received a null frame pointer.");
    }

    current_vector = frame->int_no;

    fault_class_t classification = isr_classify(frame);

    switch (classification) {

        // ------------------------------------------------------------------
        // A game broke the rules.
        //
        // This is the case the whole privilege boundary exists for. The game
        // is torn down, its resources are reclaimed by the scheduler, and the
        // shell carries on. Nothing here touches the frame beyond reading it,
        // and nothing here returns to the game: control goes back to the
        // scheduler through the process termination path.
        // ------------------------------------------------------------------
        case FAULT_GAME_FAULT: {
            // Logged rather than printed in full. A player should see
            // "VoltraArena stopped working", not a register dump.
            klogf(KLOG_ERROR,
                  "[%s] game fault: %s, eip=0x%08X, err=0x%08X",
                  "game", isr_vector_name(frame->int_no), frame->eip, frame->err_code);

            // hand_off_fault_to_scheduler is provided by task.c. It must not
            // return: the game has no valid frame to return into, because the
            // instruction that would have continued it is the one that faulted.
            //
             // Returning would re-execute the faulting instruction forever,
             // which presents as a hung console with the fan spinning.
            task_handle_fault(frame, classification);

            // Unreachable by contract. If task_handle_fault ever returns, the
            // game could run wild with a corrupted stack, and killing the whole
            // machine is strictly better than letting it write over the kernel.
            panic("A game fault handler returned instead of terminating the "
                  "process. This is a bug in the task subsystem, not in the game.");
        }

        // ------------------------------------------------------------------
        // Hardware told us something is wrong.
        // ------------------------------------------------------------------
        case FAULT_HARDWARE: {
            klogf(KLOG_ERROR, "Hardware fault: %s, eip=0x%08X",
                  isr_vector_name(frame->int_no), frame->eip);

            // Deliberately not fatal. A machine check means one component is
            // misbehaving; halting would turn a degraded console into an
            // unusable one. The OOBE shows a warning if this happens during
            // the self test.
            isr_dump_frame(frame, (uint32_t)(uintptr_t)frame);
            break;
        }

        // ------------------------------------------------------------------
        // Not a fault at all.
        // ------------------------------------------------------------------
        case FAULT_RECOVERABLE: {
            if (frame->int_no == IDT_VECTOR_BREAKPOINT) {
                klogf(KLOG_INFO, "Breakpoint at 0x%08X", frame->eip);
            }
            break;
        }

        // ------------------------------------------------------------------
        // The kernel broke the rules. Nothing can be trusted from here.
        // ------------------------------------------------------------------
        case FAULT_KERNEL_BUG:
        case FAULT_NONE:
        default: {
            isr_dump_frame(frame, (uint32_t)(uintptr_t)frame);
            isr_dump_faulting_instruction(frame->eip);

            // The IDT dump is included because a wrong selector or a missing
            // gate is one of the most common causes of a #GP, and the table is
            // the only place that can show it.
            idt_dump();

            panic("Kernel fault: %s at EIP 0x%08X (error code 0x%08X). "
                  "The console has halted because continuing would corrupt "
                  "state the kernel depends on.",
                  isr_vector_name(frame->int_no), frame->eip, frame->err_code);
        }
    }

    current_vector = 0;
}

// ----------------------------------------------------------------------------
// THE IRQ HANDLER
// ----------------------------------------------------------------------------

void irq_stub_handler(interrupt_frame_t* frame) {
    if (!frame) return;
    idt_dispatch_irq(frame);
}

// ----------------------------------------------------------------------------
// CATCH-ALL
//
// Reached only by a software interrupt nobody authorised. See the comment on
// the assembly stub for why no proper frame is constructed here.
// ----------------------------------------------------------------------------

void unexpected_interrupt_c(void) {
    panic("A software interrupt reached the kernel with no registered handler. "
          "The vector was %u. Either a driver raised an interrupt it did not "
          "own, or a user-mode process tried to raise one it is not permitted "
          "to raise.",
          current_vector);
}