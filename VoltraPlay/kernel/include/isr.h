/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - INTERRUPT HANDLING
 * ============================================================================
 *
 * The C half of the interrupt path. The assembly stubs in src/isr.S rebuild a
 * uniform stack frame and call into here; this file decides what each vector
 * actually means and what to do about it.
 *
 * THE JOB OF THIS FILE
 *
 *   1. Turn a vector number into a human-readable reason.
 *   2. Decode the CPU error code, which is where the useful detail lives.
 *   3. Tell a bug in the kernel apart from a bug in a game. This distinction
 *      is the whole reason VoltraPlay can be both a console and a kernel:
 *      a misbehaving cartridge gets killed, the shell keeps running, and
 *      nobody sees a blue screen.
 *   4. Panic with enough state that the fault can be found, when the fault is
 *      genuinely the kernel's.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_ISR_H
#define VOLTRAPLAY_ISR_H

#include "idt.h"
#include "task.h"

// ----------------------------------------------------------------------------
// EXCEPTION CLASSIFICATION
//
// This is the classification that decides whether a fault kills a game or the
// machine. It is the single most important concept in this file.
//
// The enum itself lives in task.h, because the same five answers are needed by
// the task subsystem and the two must not be able to drift apart: a fault
// classified as a game fault here and a kernel fault there would mean a
// cartridge taking the console down with it. Declaring it once and including
// the header is what makes that impossible.
//
// The FAULT_ names are kept as aliases because this is where they are read, and
// the fault_class_t typedef is what the handler signatures below use.
// ----------------------------------------------------------------------------

typedef task_fault_class_t fault_class_t;

#define FAULT_NONE         TASK_FAULT_NONE
#define FAULT_KERNEL_BUG   TASK_FAULT_KERNEL
#define FAULT_GAME_FAULT   TASK_FAULT_GAME
#define FAULT_HARDWARE     TASK_FAULT_HARDWARE
#define FAULT_RECOVERABLE  TASK_FAULT_RECOVERABLE

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

// Classify an exception from its frame. Exposed so the scheduler and the
// debugger can ask the same question the handler does.
fault_class_t isr_classify(const interrupt_frame_t* frame);

// Human-readable name for a vector, e.g. "Page Fault". Never NULL.
const char* isr_vector_name(uint32_t vector);

// Decode a CPU error code into a human-readable description. The strings are
// static, so the buffer parameter only holds the numbers specific to the
// fault, such as the faulting address of a #PF.
void isr_decode_error_code(uint32_t vector, uint32_t error_code,
                           char* buffer, uint32_t buffer_size);

// Print the full diagnostic for a fault: vector, error code, all general
// registers, segment registers, EFLAGS, and the faulting instruction. Called
// before a panic and before a process kill, so it has to work when the rest of
// the system is already in trouble.
void isr_dump_frame(const interrupt_frame_t* frame, uint32_t frame_pointer_value);

// Print a hex + disassembly view of the faulting instruction. Shows enough
// bytes to identify the opcode even when there is no symbol for it, because
// "invalid opcode at 0xC0031F4" is actionable and "invalid opcode" is not.
void isr_dump_faulting_instruction(uint32_t eip);

// The vector currently being handled, for code that has no frame to hand, such
// as the scheduler's "why did this task die" path. Written by isr_stub_handler.
extern volatile uint32_t current_vector;

#endif /* VOLTRAPLAY_ISR_H */