/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - 8259A PROGRAMMABLE INTERRUPT CONTROLLER
 * ============================================================================
 *
 * The original IBM PC interrupt controller: two chips, sixteen IRQ lines
 * between them, the slave cascaded onto the master's line 2.
 *
 * The detailed rationale for the remap sequence, including the off-by-one that
 * makes every hand-written PIC initialiser look wrong, lives in src/idt.c next
 * to the code it describes.
 *
 * WHAT THIS MODULE IS FOR
 * Driver-level control. A driver claims an IRQ line, installs a handler, and
 * unmasks the line. Nothing else touches the mask register. That discipline is
 * what makes "this device does not work" a five-minute diagnosis rather than a
 * search through every driver for an unbalanced mask.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_PIC_H
#define VOLTRAPLAY_PIC_H

#include "vtypes.h"

// ----------------------------------------------------------------------------
// IRQ LINE NUMBERS
//
// These are the numbers a driver thinks in. They are not the interrupt vectors
// they map to: the remap in idt.c puts IRQ 0 on vector 32 and IRQ 15 on
// vector 47. Drivers use the line numbers; the IDT uses the vectors.
// ----------------------------------------------------------------------------

#define IRQ_TIMER            0
#define IRQ_KEYBOARD         1
#define IRQ_CASCADE          2   // the slave PIC is wired here. Never claim it.
#define IRQ_COM2             3
#define IRQ_COM1             4
#define IRQ_LPT2             5
#define IRQ_FLOPPY           6
#define IRQ_RTC              8   // the real-time clock, which is not IRQ 0
#define IRQ_ACPI             9
#define IRQ_MOUSE            12
#define IRQ_FPU              13
#define IRQ_PRIMARY_DMA      14
#define IRQ_SECONDARY_DMA    15

#define IRQ_LINES            16
#define PIC_COUNT            2

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

// Unmask one line. Drivers call this once their handler is installed and their
// device is programmed. Claiming IRQ_CASCADE through this is a programming
// error: masking it makes every IRQ 8-15 unreachable.
void pic_unmask(uint8_t irq);

void pic_mask(uint8_t irq);

void pic_mask_all(void);
void pic_unmask_all(void);

// Acknowledge an interrupt. For a line on the slave chip this sends two EOIs,
// one to each controller, because the master also saw the cascade. Getting
// this wrong drops every second interrupt from the device.
void pic_send_eoi(uint8_t irq);

// Read a chip's interrupt mask register, 1 for masked.
uint8_t pic_get_mask(uint8_t pic);

// Read a chip's in-service register. A set bit means an interrupt was
// acknowledged and not yet completed, which is how a stuck device is
// distinguished from a dead one during debugging.
uint8_t pic_get_isr(uint8_t pic);

// Remap both chips and mask everything. Called from idt_init and never
// afterwards; calling it twice would orphan any driver already registered.
void pic_remap_and_mask(void);

#endif /* VOLTRAPLAY_PIC_H */