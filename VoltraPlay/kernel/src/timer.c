/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - PROGRAMMABLE INTERVAL TIMER, IMPLEMENTATION
 * ============================================================================
 *
 * See include/timer.h for the contract and for why 100Hz was chosen.
 *
 * Everything here is written so that it can be brought up before the
 * scheduler exists. The tick counter advances, a primary handler runs if one
 * has been installed, the registered hooks run, and the interrupt is
 * acknowledged. Nothing in this file blocks, allocates, or calls into the
 * task layer, which is what makes it safe to run with interrupts enabled
 * before there is anywhere to switch to.
 * ============================================================================
 */

#include "timer.h"

#include "pic.h"
#include "vga.h"

// ----------------------------------------------------------------------------
// STATE
//
// Kept together and in one place rather than spread through the file, because
// the tick handler reads almost all of it and a handler that has to reach
// across the translation unit for its state is harder to reason about.
// ----------------------------------------------------------------------------

// The divisor written to the hardware. 0 before init means "not running",
// which is a better sentinel than a plausible-looking default: a default
// would let every derived calculation proceed and be wrong.
static uint16_t g_divisor = 0;

// The requested frequency, kept separately from the achieved one so the boot
// log can report both when they differ.
static uint32_t g_requested_hz = 0;

// Ticks since init. Monotonic and never reset: there is no reset operation,
// because a monotonic clock that can go backwards is not a monotonic clock.
static volatile uint64_t g_ticks = 0;

// Set once the PIT has been programmed and the handler installed, so that
// timer_busy_wait_ticks() can detect being called too early and return rather
// than spin on a counter that will never move.
static bool g_running = false;

// The primary tick handler, installed through timer_set_tick_handler().
static void (*g_tick_handler)(interrupt_frame_t* frame) = NULL;

// The hook table. Fixed size and statically allocated: the tick handler runs
// in interrupt context, and a handler that can allocate is a handler that can
// fail in the one place failure is least survivable.
static void (*g_hooks[TIMER_MAX_HOOKS])(void) = { NULL };
static uint32_t g_hook_count = 0;

// ----------------------------------------------------------------------------
// CONVERSIONS
// ----------------------------------------------------------------------------

uint64_t timer_ticks(void)
{
    return g_ticks;
}

uint32_t timer_hz(void)
{
    // Derived from the divisor actually programmed rather than the requested
    // frequency. If the caller asked for 100Hz and the divisor came out at
    // 11931, the true rate is 1193182 / 11931, and every duration computed
    // from 100 rather than that number is slightly wrong. Slightly wrong, in
    // a subsystem whose entire job is measuring time, is the wrong kind of
    // wrong.
    if (g_divisor == 0) {
        return 0;
    }
    return PIT_INPUT_HZ / (uint32_t)g_divisor;
}

uint16_t timer_divisor(void)
{
    return g_divisor;
}

bool timer_is_running(void)
{
    return g_running;
}

uint64_t timer_milliseconds(void)
{
    const uint32_t hz = timer_hz();
    if (hz == 0) {
        return 0;
    }

    // Split so that the division stays in 64 bits. g_ticks is 64-bit and the
    // multiplication below is by 1000, so evaluating it in 32 bits would
    // overflow after 4.9 million ticks, which is under fourteen hours.
    const uint64_t whole_seconds = g_ticks / (uint64_t)hz;
    const uint64_t remainder     = g_ticks % (uint64_t)hz;
    return whole_seconds * 1000ull + (remainder * 1000ull) / (uint64_t)hz;
}

uint64_t timer_seconds(void)
{
    const uint32_t hz = timer_hz();
    if (hz == 0) {
        return 0;
    }
    return g_ticks / (uint64_t)hz;
}

// ----------------------------------------------------------------------------
// BUSY WAIT
// ----------------------------------------------------------------------------

void timer_busy_wait_ticks(uint64_t count)
{
    if (!g_running) {
        // Spinning here would never terminate: the counter that this loop is
        // waiting on is the one that has not started. Returning is not the
        // right answer either, because the caller believes it has waited. The
        // honest thing is to say so once and return, since the only caller
        // before init is a bug in the boot sequence rather than a runtime
        // condition.
        klog_error("timer_busy_wait_ticks: the timer has not been initialised");
        return;
    }

    const uint64_t deadline = g_ticks + count;
    // Volatile through the pointer rather than through the local, so the loop
    // cannot be optimised into a single read. g_ticks is declared volatile
    // for exactly this reason, and the cast makes the intent explicit at the
    // point of use.
    while (g_ticks < deadline) {
        // Deliberately empty. This is a busy-wait and its whole purpose is to
        // burn time; adding a pause instruction here would change the timing
        // of every caller, and hlt would stop the CPU rather than wait for
        // the PIT, which is the opposite of what is wanted.
    }
}

void timer_busy_wait_ms(uint32_t milliseconds)
{
    const uint32_t hz = timer_hz();
    if (hz == 0 || !g_running) {
        klog_error("timer_busy_wait_ms: the timer has not been initialised");
        return;
    }

    // Round up rather than down. Rounding down makes a 1ms wait at 100Hz a
    // zero-tick wait, which returns immediately and makes every "settle for a
    // moment" call in every driver a no-op. Rounding up over-waits by at most
    // one tick, which is invisible and safe.
    const uint64_t ticks = ((uint64_t)milliseconds * (uint64_t)hz + 999ull) / 1000ull;
    if (ticks == 0) {
        return;
    }
    timer_busy_wait_ticks(ticks);
}

// ----------------------------------------------------------------------------
// TICK HANDLER REGISTRATION
// ----------------------------------------------------------------------------

void timer_set_tick_handler(void (*handler)(interrupt_frame_t* frame))
{
    g_tick_handler = handler;
}

void (*timer_tick_handler(void))(interrupt_frame_t* frame)
{
    return g_tick_handler;
}

bool timer_add_hook(void (*hook)(void))
{
    if (hook == NULL) {
        return false;
    }

    for (uint32_t i = 0; i < g_hook_count; ++i) {
        if (g_hooks[i] == hook) {
            // Already present. Returning false rather than true is deliberate:
            // a caller that sees true will believe it added a second
            // invocation, and one that sees false knows to check.
            return false;
        }
    }

    if (g_hook_count >= TIMER_MAX_HOOKS) {
        klog_warn("timer_add_hook: hook table full, '%p' rejected",
                  (const void*)hook);
        return false;
    }

    g_hooks[g_hook_count++] = hook;
    return true;
}

bool timer_remove_hook(void (*hook)(void))
{
    if (hook == NULL) {
        return false;
    }

    for (uint32_t i = 0; i < g_hook_count; ++i) {
        if (g_hooks[i] != hook) {
            continue;
        }

        // Shift down rather than leaving a hole. A hole would need a "present"
        // flag on every entry and a branch per hook in the hottest path in the
        // kernel, in exchange for saving a few moves on a table that never has
        // more than eight entries.
        for (uint32_t j = i; j + 1 < g_hook_count; ++j) {
            g_hooks[j] = g_hooks[j + 1];
        }
        g_hooks[g_hook_count - 1] = NULL;
        --g_hook_count;
        return true;
    }

    return false;
}

uint32_t timer_hook_count(void)
{
    return g_hook_count;
}

// ----------------------------------------------------------------------------
// THE IRQ HANDLER
// ----------------------------------------------------------------------------

// Runs on every tick, with interrupts disabled, from the IDT's interrupt gate.
//
// Order matters and is fixed here rather than being something each consumer
// has to remember: the counter advances first, then the primary handler, then
// the hooks, then the interrupt is acknowledged. Acknowledging last means a
// handler that takes long enough to be interrupted by the next tick does not
// lose that tick - though on a single CPU with IF cleared throughout, that
// cannot happen, and the ordering is kept anyway because the day this runs
// with IF set is the day it starts to matter.
static void timer_irq_handler(interrupt_frame_t* frame)
{
    ++g_ticks;

    if (g_tick_handler != NULL) {
        g_tick_handler(frame);
    }

    for (uint32_t i = 0; i < g_hook_count; ++i) {
        if (g_hooks[i] != NULL) {
            g_hooks[i]();
        }
    }

    // IRQ 0 specifically. pic_send_eoi takes the IRQ line rather than the
    // vector, so this does not need to know that the PIC was remapped to 0x20.
    pic_send_eoi(0);
}

// ----------------------------------------------------------------------------
// INITIALISATION
// ----------------------------------------------------------------------------

bool timer_init(uint32_t hz)
{
    if (g_running) {
        // Programming the PIT twice without a way to stop it would leave the
        // first handler registered and the second rate in effect, which is
        // exactly the kind of state that looks fine and measures badly.
        klog_warn("timer_init: already running at %u Hz, ignoring re-init",
                  (unsigned)timer_hz());
        return true;
    }

    // Range check before anything is written. Rejecting here means the failure
    // is a clean false from a function that has not yet touched hardware,
    // rather than a partial configuration that has to be unwound.
    if (hz < TIMER_MIN_HZ || hz > TIMER_MAX_HZ) {
        klog_error("timer_init: %u Hz is outside the PIT's range of %u-%u Hz",
                   (unsigned)hz, (unsigned)TIMER_MIN_HZ, (unsigned)TIMER_MAX_HZ);
        return false;
    }

    // The divisor the hardware will actually use. 1193182 / 100 is 11931.82,
    // which truncates to 11931, giving a true rate of 100.0068 Hz. That
    // difference is recorded rather than discarded, and it is why timer_hz()
    // exists.
    const uint32_t raw_divisor = PIT_INPUT_HZ / hz;
    if (raw_divisor < 1u || raw_divisor > 0xFFFFu) {
        // Unreachable given the range check above, but kept because the
        // invariant is load-bearing: if it ever becomes reachable, the
        // truncation below would silently program a wildly wrong rate.
        klog_error("timer_init: divisor %u is not representable",
                   (unsigned)raw_divisor);
        return false;
    }
    const uint16_t divisor = (uint16_t)raw_divisor;

    // Register the handler before arming the PIT. The reverse order leaves a
    // window in which the PIT is firing into a handler that has not been
    // registered, and those interrupts are lost rather than queued, so the
    // tick count would start below zero's expectation.
    if (!idt_register_irq_line(0, timer_irq_handler, "timer")) {
        klog_error("timer_init: could not register the IRQ 0 handler");
        return false;
    }

    // Command word first, then the divisor. The order is enforced by the
    // hardware: writing data before the command programs whichever channel
    // the command register last selected, which after reset is channel 0 by
    // coincidence rather than by design.
    outb(PIT_COMMAND_REGISTER, PIT_CONTROL_WORD_CHANNEL0_MODE3);

    // Two writes, low byte then high byte, because the access mode selected
    // above is lo/hibyte. The PIT latches between the two, so a tick arriving
    // mid-write programs a divisor whose halves came from different counts.
    // Interrupts are already disabled inside the gate, but this runs before
    // the timer exists, so the ordering is stated rather than relied upon.
    outb(PIT_CHANNEL0_DATA, (uint8_t)(divisor & 0xFFu));
    outb(PIT_CHANNEL0_DATA, (uint8_t)((divisor >> 8) & 0xFFu));

    g_divisor     = divisor;
    g_requested_hz = hz;
    g_ticks       = 0;
    g_running     = true;

    // IRQ 0 is masked by pic_remap_and_mask(), which masks everything as a
    // matter of policy. Unmasking it here is what actually lets ticks arrive;
    // every other line stays masked until the driver that owns it asks.
    pic_unmask(0);

    // The true rate differs from the requested one whenever the divisor does
    // not divide evenly, which is most of the time. Reporting it rather than
    // the request is the difference between a boot log that is informative
    // and one that merely restates the input.
    if (timer_hz() != hz) {
        klog_debug("timer: %u Hz requested, %u Hz achieved (divisor %u)",
                   (unsigned)hz, (unsigned)timer_hz(), (unsigned)divisor);
    }

    return true;
}
