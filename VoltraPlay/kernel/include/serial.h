/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - SERIAL CONSOLE (COM1)
 * ============================================================================
 *
 * A polling UART driver for the first serial port. There is nothing glamorous
 * about it and that is the point: the screen is the kernel's interface, but a
 * screen cannot be read by a build machine, by a log archiver, or by a person
 * looking at a crash from three days ago. Serial output is what turns "it
 * booted on my desk" into evidence.
 *
 * WHAT THIS DRIVER IS NOT
 *
 * It does not take interrupts. It does not buffer. It does not implement flow
 * control beyond holding RTS up. Every character is written by spinning on the
 * line status register until the transmit holding register is empty, which on a
 * 16550 FIFO is a handful of reads. The alternative - an interrupt-driven
 * console - would put UART servicing on the same PIC the kernel's timer needs,
 * and a console that can lose output while the scheduler is holding a lock is
 * worse than a console that is slow. Boot output is a few kilobytes; spinning
 * for it costs nothing.
 *
 * It is also deliberately usable before the IDT exists, which is why it polls
 * rather than waits.
 *
 * ============================================================================
 */

#ifndef VOLTRAPLAY_SERIAL_H
#define VOLTRAPLAY_SERIAL_H

#include "vtypes.h"

// ----------------------------------------------------------------------------
// LIFECYCLE
// ----------------------------------------------------------------------------

// Program the UART: 38400 baud, 8 data bits, no parity, one stop bit, FIFOs
// on. Runs a loopback self-test and returns whether a working UART answered, so
// a machine with no serial port is a knowable condition rather than a source of
// silent data loss. Safe to call before the GDT, IDT or allocator exist.
bool serial_init(void);

// Whether serial_init found a working UART. When false, every write below is a
// no-op, which lets the rest of the kernel mirror its output unconditionally.
bool serial_is_available(void);

// ----------------------------------------------------------------------------
// OUTPUT
// ----------------------------------------------------------------------------

// Write one byte, spinning until the transmitter will accept it.
void serial_putc(char c);

// Write exactly 'length' bytes. Not a string: embedded NULs are transmitted.
void serial_write(const char* data, size_t length);

// Write a NUL-terminated string, without a line ending.
void serial_puts(const char* text);

// Write a NUL-terminated string followed by CR LF. The newline matters: a
// capture file with bare LFs renders differently in every tool that reads it,
// and CR LF is what the serial convention expects.
void serial_write_line(const char* text);

// ----------------------------------------------------------------------------
// INPUT
// ----------------------------------------------------------------------------

// True when a byte is waiting in the receive buffer. Unused by the current
// bring-up path but part of the contract a serial console implies.
bool serial_rx_ready(void);

// Read one received byte, or 0 when none is waiting. Callers that need to
// distinguish a genuine NUL from an empty buffer should poll serial_rx_ready
// first.
char serial_getc(void);

#endif // VOLTRAPLAY_SERIAL_H
