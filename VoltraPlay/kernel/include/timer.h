/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - PROGRAMMABLE INTERVAL TIMER
 * ============================================================================
 *
 * The PIT is the only source of time the kernel has before the RTC is read and
 * the network is up. Everything that measures a duration in VoltraPlay -
 * how long a frame took, when a download should time out, when the audio
 * mixer needs its next buffer - is ultimately a count of the ticks this
 * subsystem produces.
 *
 * WHY 100 Hz RATHER THAN 1000
 *
 * The frequency is a real trade-off rather than a default. At 1000 Hz the
 * handler runs every millisecond, which on a 32-bit handheld means the
 * interrupt entry, the tick increment, the scheduler check and the EOI
 * consume a measurable slice of the second. At 100 Hz the tick is 10ms, which
 * is finer than the refresh interval of the display, finer than the latency
 * budget of the audio mixer, and finer than the granularity a person can
 * perceive in a UI transition. Nothing in VoltraPlay needs better than 10ms,
 * and 100Hz costs a tenth of the interrupt traffic.
 *
 * The cost is real and is stated rather than hidden: a task that calls
 * task_sleep(1) does not sleep for 1ms, it sleeps for one tick, which is 10ms.
 * That is the correct behaviour for a games console - it makes the scheduler
 * deterministic - but it means this timer is not a precision instrument and
 * must not be used as one. Anything needing finer resolution needs the APIC
 * timer or the TSC, neither of which exists yet.
 *
 * THE HARDWARE
 *
 * The PIT has three channels, clocked at 1193182 Hz (1.193182 MHz). That
 * number is not a round figure because it is the NTSC colour burst frequency
 * divided by four, which is where the original PC's crystal came from. Every
 * divisor in this file is therefore a division of a number that looks random
 * and is not.
 *
 *   channel 0  connected to IRQ 0. Used here as the system tick.
 *   channel 1  used by the DRAM refresh on the original PC. Left alone: on
 *              modern hardware it is unused, but programming it anyway risks
 *              nothing and gains nothing, so it is not touched.
 *   channel 2  connected to the PC speaker. Owned by the audio subsystem, not
 *              by this file. This file deliberately never writes to port 0x42
 *              so that a later speaker or audio driver has no hidden state to
 *              unwind.
 *
 * THE MODE
 *
 * Channel 0 is programmed in mode 3, square wave. Mode 2 (rate generator)
 * would also work and is what most kernels use, but mode 3 keeps the output
 * line high for most of the period, which means the interrupt arrives at the
 * start of the interval rather than at the end of a countdown. On a machine
 * with no APIC that is a marginally more predictable interrupt point.
 *
 * The divisor is written in lo/hibyte access mode (access mode 3 in the
 * control word) because the divisor does not fit in one byte. A 32-bit
 * divisor would need a mode this PIT does not have, so the divisor is
 * truncated to 16 bits and the resulting frequency is reported back rather
 * than assumed. Reporting the actual frequency is what makes the tick-to-
 * millisecond conversion honest when 1193182 / 100 does not divide evenly.
 *
 * WHAT THIS FILE DOES NOT DO
 *
 * It does not sleep. Sleeping requires the scheduler to be able to block the
 * caller and switch to something else, which is task_sleep()'s job and needs
 * task.c. This file only counts and offers a busy-wait, so that it can be
 * brought up before the scheduler exists.
 *
 * It does not read the RTC. The CMOS clock is the wall clock and is a
 * different problem; this is a monotonic counter that starts at zero when the
 * kernel boots and says nothing about the date.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_TIMER_H
#define VOLTRAPLAY_TIMER_H

#include "vtypes.h"
#include "idt.h"

// ----------------------------------------------------------------------------
// THE PIT
//
// Port numbers, named rather than inlined, because the same values appear in
// the audio subsystem and a typo in a port number on real hardware writes to
// an unrelated device instead of failing.
// ----------------------------------------------------------------------------

#define PIT_CHANNEL0_DATA     0x40u
#define PIT_CHANNEL1_DATA     0x41u
#define PIT_CHANNEL2_DATA     0x42u
#define PIT_COMMAND_REGISTER  0x43u

// The input clock, in Hz. Named as a constant because every divisor in this
// subsystem is expressed in terms of it, and because it is the one number
// here that is a property of the hardware rather than a choice.
#define PIT_INPUT_HZ          1193182u

// The frequency the tick is requested at. The actual frequency after
// quantisation to a 16-bit divisor is reported by timer_hz(); see
// timer_divisor() for why they differ.
#define TIMER_DEFAULT_HZ      100u

// Sanity bounds on the requested frequency. The PIT's divisor is 16 bits, so
// the lowest usable frequency is PIT_INPUT_HZ / 65535 and the highest is
// PIT_INPUT_HZ / 2 (a divisor of 1 is not reliably accepted). Requesting
// outside that range is a programming error and is rejected rather than
// silently clamped, because a silently clamped frequency turns every
// subsequent duration calculation into a lie that looks like a number.
#define TIMER_MIN_HZ          1u
#define TIMER_MAX_HZ          (PIT_INPUT_HZ / 2u)

// Control word construction. Written out as named bits rather than magic
// hex because the encoding is genuinely dense and getting one bit wrong
// programs a different mode rather than failing.
//
//   bits 7-6  channel select: 00 = channel 0
//   bits 5-4  access mode:    11 = lo/hibyte
//   bits 3-2  operating mode: 11 = mode 3, square wave
//   bits 1-0  BCD mode:       0  = binary
#define PIT_CTRL_CHANNEL0           0x00u
#define PIT_CTRL_ACCESS_LOHIBYTE    0x30u
#define PIT_CTRL_MODE3_SQUARE       0x06u
#define PIT_CTRL_BINARY             0x00u

#define PIT_CONTROL_WORD_CHANNEL0_MODE3 \
    (PIT_CTRL_CHANNEL0 | PIT_CTRL_ACCESS_LOHIBYTE | \
     PIT_CTRL_MODE3_SQUARE | PIT_CTRL_BINARY)

// ----------------------------------------------------------------------------
// TICK COUNTER
//
// Monotonic, starting at zero when the kernel boots, counting timer ticks.
// It is 64-bit so that it cannot wrap: at 100 Hz a 32-bit tick counter
// wraps after 497 days, which is long, but a wrap in a monotonic clock is a
// silent correctness failure that only shows up as a negative duration on a
// machine that has been left running. There is no reason to accept that.
// ----------------------------------------------------------------------------

// The tick the kernel is currently on. 0 before timer_init(), then strictly
// increasing.
uint64_t timer_ticks(void);

// Milliseconds since timer_init(). Derived from timer_ticks() and the actual
// programmed frequency rather than assuming 100Hz was achieved exactly, so a
// divisor that rounded up does not make every duration 0.01% wrong.
uint64_t timer_milliseconds(void);

// Seconds since timer_init(). Whole seconds only; there is no fractional
// accessor because nothing in the kernel needs one and a fractional accessor
// would invite callers to treat this as a wall clock.
uint64_t timer_seconds(void);

// The tick frequency actually achieved, in Hz. This is PIT_INPUT_HZ divided
// by the divisor that was written to the hardware, which differs from the
// requested frequency whenever the divisor does not divide evenly. Callers
// that compute durations must use this, not the requested value.
uint32_t timer_hz(void);

// The divisor that was actually programmed, 16-bit. Exposed so the audio
// subsystem can compute its own timing from the same number rather than
// re-deriving it and disagreeing by one.
uint16_t timer_divisor(void);

// Whether timer_init() has run. Used by subsystems that can tolerate being
// called before the timer exists - a busy-wait before the timer is up is a
// spin on a counter that never moves, which hangs rather than returns.
bool timer_is_running(void);

// ----------------------------------------------------------------------------
// INITIALISATION
// ----------------------------------------------------------------------------

// Programme channel 0 and install the IRQ 0 handler.
//
// Returns false if the requested frequency is out of range or if the handler
// could not be registered. On failure the PIT is not left half-programmed:
// either the tick runs at the requested rate or it does not run at all,
// because a kernel whose timer is running at an unknown rate is worse than
// one whose timer is stopped, since the first one produces confident wrong
// answers.
bool timer_init(uint32_t hz);

// ----------------------------------------------------------------------------
// HANDLER
//
// The scheduler installs its own tick handler through this rather than being
// wired in directly, so that task.c can be brought up before timer.c knows
// anything about tasks, and so the timer remains testable without a scheduler.
// ----------------------------------------------------------------------------

// Install the function called on every tick, after the counter is advanced and
// before the EOI is sent. Passing NULL removes the handler, which leaves the
// counter running and nothing else happening - the correct state for early
// boot, before there is a scheduler to notify.
//
// The handler runs with interrupts disabled. It must be short and must not
// block, because blocking inside an interrupt handler on a single-CPU machine
// is an unconditional deadlock: there is nobody left to unblock it.
void timer_set_tick_handler(void (*handler)(interrupt_frame_t* frame));

// The handler currently installed, or NULL. Exposed for diagnostics rather
// than for replacement: two parties both setting the tick handler is how the
// scheduler silently stops being called.
void (*timer_tick_handler(void))(interrupt_frame_t* frame);

// ----------------------------------------------------------------------------
// WAITING
// ----------------------------------------------------------------------------

// Spin until 'count' ticks have elapsed, or forever if the timer is not
// running.
//
// This is a busy-wait and burns the CPU for the whole duration. It exists for
// the cases where burning the CPU is the correct thing to do: waiting for
// hardware that is not interrupt driven during early boot, and giving a
// driver a few microseconds to settle. It must not be used for anything a
// human waits for, because at 100Hz a 200ms spin is twenty ticks of a core
// spent doing nothing at all.
void timer_busy_wait_ticks(uint64_t count);

// Spin for an approximate number of milliseconds. Approximate because the
// conversion goes through ticks, so the true duration is rounded to the tick
// boundary - at 100Hz, to the nearest 10ms. Callers needing better than that
// need a different clock, not a different call here.
void timer_busy_wait_ms(uint32_t milliseconds);

// ----------------------------------------------------------------------------
// CALLBACK REGISTRATION
//
// A single tick handler is not enough: the scheduler needs the tick, and the
// audio subsystem will need to know the tick has advanced to decide whether a
// buffer is late. Rather than chaining by hand in one handler, this provides
// a small fixed table so each consumer registers independently.
// ----------------------------------------------------------------------------

#define TIMER_MAX_HOOKS 8

// Register a function to be called on every tick, after the counter advances.
// Returns false if the table is full or the same hook is already registered.
// Registration order is the calling order, so a consumer that must see ticks
// before another registers first.
bool timer_add_hook(void (*hook)(void));

// Remove a previously registered hook. Returns false if it was not present.
bool timer_remove_hook(void (*hook)(void));

// How many hooks are registered. Used by the boot log to show what is
// consuming ticks.
uint32_t timer_hook_count(void);

#endif /* VOLTRAPLAY_TIMER_H */
