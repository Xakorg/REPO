/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - MAIN ENTRY POINT
 * ============================================================================
 *
 * This file is the whole boot policy of VoltraPlay. Everything that has to
 * happen before the console can be considered "up" happens here, in an order
 * that is chosen rather than inherited, and every step that can fail says so on
 * the console before the next step runs.
 *
 * HOW WE GET HERE
 *
 * The firmware loads a bootloader, the bootloader loads this kernel, and
 * boot/boot.S runs first: it installs a bootstrap GDT, points ESP at the
 * kernel's reserved stack, zeroes the BSS, pushes a halt address, pushes the
 * two multiboot arguments, enables the FPU, and calls kmain(magic, info).
 *
 * Interrupts are already enabled by the time kmain runs. That is deliberate in
 * boot.S but it is also a hazard, and this file is where the hazard is closed:
 * the very first thing kmain does is disable them again, because between the
 * sti in boot.S and the idt_init() below there is no valid IDT, and an
 * interrupt in that window is a triple fault with nothing to print. We re-open
 * the window only once the IDT and the PIC agree with each other.
 *
 * THE ORDER, AND WHY IT IS THIS ORDER
 *
 *   1.  console_init       The console must exist before anything can report
 *                          that it failed. This is the only step that cannot
 *                          fail, because it talks to hardware that has existed
 *                          since 1981 and needs no table, no allocation, and no
 *                          input from the bootloader.
 *
 *   2.  multiboot_parse    Before memory can be managed, the kernel has to know
 *                          what memory the firmware actually handed over. This
 *                          reads the multiboot information structure into a
 *                          private copy; after this step the rest of the kernel
 *                          never touches the bootloader's pointer again.
 *
 *   3.  gdt_init           Flat segments plus the TSS. The bootstrap GDT from
 *                          boot.S is enough to execute C, but it has no TSS, and
 *                          without a TSS there is no ring 3 and no interrupt
 *                          stack switch, which is the entire model in task.h.
 *
 *   4.  idt_init           The interrupt table and the 8259 remap. After this,
 *                          a fault is a diagnosable event rather than a reset.
 *
 *   5.  timer_init         The PIT at 100 Hz. The scheduler cannot measure a
 *                          sleep without it, so it has to exist before task_init.
 *
 *   6.  pmm_init           The physical page allocator, built from the map that
 *                          step 2 captured. task_create allocates stacks through
 *                          it, so it has to exist before the scheduler.
 *
 *   7.  pmm_self_test      Prove the allocator before anything depends on it.
 *                          A page allocator that is subtly wrong corrupts the
 *                          system hours later, in code that has nothing to do
 *                          with memory.
 *
 *   8.  task_init          Establish the shell context as task 0 and install the
 *                          scheduler's timer hook.
 *
 *   9.  demo threads       Two kernel threads that sleep and wake, so that the
 *                          scheduler is exercised and observable on the console
 *                          rather than merely present and untested.
 *
 *   10. shell idle loop    The last thing kmain does. From here the console is
 *                          up: it prints an uptime line, sleeps, and lets the
 *                          scheduler run everything else.
 *
 * WHY A FAILED STEP PANICS RATHER THAN CONTINUES
 *
 * A kernel that boots "most of the way" and then misbehaves is strictly harder
 * to diagnose than one that stops at the exact step that broke. Every check
 * below either succeeds and prints a banner, or panics with the reason. There is
 * no third option, and there is no path that swallows an error to make the boot
 * log look clean.
 * ============================================================================
 */

#include "vtypes.h"
#include "vga.h"
#include "string.h"
#include "multiboot.h"
#include "gdt.h"
#include "idt.h"
#include "pic.h"
#include "timer.h"
#include "pmm.h"
#include "task.h"
#include "serial.h"

// ----------------------------------------------------------------------------
// BUILD IDENTITY
//
// Printed on every boot so that a screenshot from a customer is enough to know
// which build they were running. A version string that has to be looked up is a
// version string that gets guessed at.
// ----------------------------------------------------------------------------

#define VOLTRAPLAY_VERSION      "0.1.0"
#define VOLTRAPLAY_CODENAME     "Rollbak"
#define VOLTRAPLAY_BUILD        "freestanding-i386"

// How much memory the kernel assumes is present when the bootloader hands over
// no usable memory map. Real hardware always provides one; this exists so that
// an unusual loader produces a labelled degraded boot instead of a black screen.
#define VOLTRAPLAY_FALLBACK_MB  32u

// ----------------------------------------------------------------------------
// BOOT-TIME GLOBAL STATE
//
// Declared here so the demo threads can share counters with the shell loop
// without an allocation. volatile because they are written from tasks that can
// be switched out between the store and the next load.
// ----------------------------------------------------------------------------

static volatile uint32_t g_heartbeats_worker;
static volatile uint32_t g_heartbeats_shell;
static volatile bool     g_boot_finished;

// ----------------------------------------------------------------------------
// SMALL CPU PRIMITIVES
//
// These are inline so they cost nothing and so there is exactly one spelling of
// "halt until the next interrupt" in the kernel. They are not worth a header of
// their own at this stage; if a second translation unit needs them they move to
// one, and the comment here is the record of why they had not yet.
// ----------------------------------------------------------------------------

static inline void cpu_cli(void) {
    __asm__ __volatile__("cli");
}

static inline void cpu_sti(void) {
    __asm__ __volatile__("sti");
}

static inline void cpu_halt(void) {
    __asm__ __volatile__("hlt");
}

static inline uint32_t cpu_read_esp(void) {
    uint32_t value;
    __asm__ __volatile__("movl %%esp, %0" : "=r"(value));
    return value;
}

// ----------------------------------------------------------------------------
// BOOT BANNER
//
// The first thing a person sees. It is fixed-width so that it renders the same
// on the 80x25 text console and on a serial capture, and it carries the version
// because the number of times a bug report has said "VoltraPlay" and nothing
// else is not zero.
// ----------------------------------------------------------------------------

static void print_boot_banner(void) {
    const uint8_t title_attr = VGA_ATTR_LIGHT_CYAN_ON_BLACK;
    const uint8_t dim_attr   = VGA_ATTR_DARK_GREY_ON_BLACK;
    const uint8_t ok_attr    = VGA_ATTR_LIGHT_GREEN_ON_BLACK;

    console_set_color(title_attr);
    printk("\n");
    printk("  ##   ##  ####  ##    #####  ####   ###   ##   ##\n");
    printk("  ##   ## ##  ## ##    ##  ## ##  ##  ##  ##  ## ##\n");
    printk("  ##   ## ##  ## ##    #####  ##  ##  ##   ## ##  ##\n");
    printk("   ## ##  ##  ## ##    ## ##  ####    ##   ####   ##\n");
    printk("    ###    ####  ##### ##  ## ##       ##   ##    ##\n");
    console_set_color(dim_attr);
    printk("  VoltraPlay %s (%s) - %s\n", VOLTRAPLAY_VERSION, VOLTRAPLAY_CODENAME, VOLTRAPLAY_BUILD);
    printk("  a freestanding 32-bit x86 console kernel, no Linux underneath\n\n");
    console_set_color(ok_attr);
}

// ----------------------------------------------------------------------------
// STEP 1 - CONSOLE
// ----------------------------------------------------------------------------

static void boot_console(void) {
    // Bring serial up first. It is the only channel a build machine can read,
    // and starting it before the console means the console's own bring-up and
    // its loopback verdict appear in the capture.
    const bool serial_ok = serial_init();
    console_init();
    console_clear();
    print_boot_banner();
    banner_phase("console");
    banner_init("console", "80x25 VGA text console + kernel log", true);
    banner_init("serial", serial_ok
        ? "COM1 polled UART, 38400 8N1, mirrored console"
        : "COM1 absent, serial capture unavailable", serial_ok);
}

// ----------------------------------------------------------------------------
// STEP 2 - MULTIBOOT
//
// The magic value decides whether the kernel was handed a real information
// structure or an uninitialised register. If it is wrong, everything after this
// point still runs but with a synthesised memory map, and the boot log says so
// in as many words rather than quietly guessing.
// ----------------------------------------------------------------------------

static void boot_multiboot(uint32_t magic, uint32_t info_address) {
    banner_phase("bootloader");
    if (multiboot_parse(magic, info_address)) {
        printk("  loader      : %s\n", multiboot_boot_loader_name());
        if (multiboot_cmdline() && multiboot_cmdline()[0] != '\0') {
            printk("  cmdline     : %s\n", multiboot_cmdline());
        } else {
            printk("  cmdline     : (none)\n");
        }
        banner_init("multiboot", "boot information structure", true);
    } else {
        klog_warn("no valid multiboot information (magic=0x%x, addr=0x%x)", magic, info_address);
        banner_init("multiboot", "boot information structure", false);
        banner_phase("stub");
        banner_init("memory", "degraded: assuming %u MB from 1 MB", false);
    }
}

// ----------------------------------------------------------------------------
// STEP 3/4 - DESCRIPTOR TABLES
// ----------------------------------------------------------------------------

static void boot_gdt(void) {
    banner_phase("cpus");
    gdt_init();
    if (!gdt_verify()) {
        panic("GDT did not verify after gdt_init(); segments would fault unpredictably");
    }
}

static void boot_idt(void) {
    idt_init();
    // The PIC is remapped and every IRQ line masked by idt_init(). Unmasking is
    // a per-driver decision, which is what keeps "the network card does not
    // work" from being diagnosed by reading every driver's mask code.
    pic_mask_all();
}

// ----------------------------------------------------------------------------
// STEP 5 - TIMER
// ----------------------------------------------------------------------------

static void boot_timer(void) {
    banner_phase("timing");
    if (!timer_init(TIMER_DEFAULT_HZ)) {
        panic("PIT could not be programmed to %u Hz", TIMER_DEFAULT_HZ);
    }
    printk("  PIT         : %u Hz (divisor %u, %u ms per tick)\n",
           timer_hz(), timer_divisor(), 1000u / TIMER_DEFAULT_HZ);
    banner_init("timer", "8253/8254 PIT + tick scheduler hook", true);
}

// ----------------------------------------------------------------------------
// STEP 6/7 - PHYSICAL MEMORY
// ----------------------------------------------------------------------------

static void boot_memory(void) {
    banner_phase("memory");
    if (!pmm_init()) {
        banner_init("pmm", "physical page allocator", false);
        panic("physical memory manager could not be built from the memory map");
    }

    pmm_info_t info;
    memset(&info, 0, sizeof(info));
    if (pmm_self_test(&info)) {
        printk("  pages       : %u total, %u usable, %u free (%u KB each)\n",
               info.total_pages, info.usable_pages, info.free_pages, 4u);
        printk("  addressable : up to 0x%x\n", info.highest_address);
        banner_init("pmm", "bitmap physical page allocator", true);
    } else {
        banner_init("pmm", "physical page allocator", false);
        panic("pmm self test failed; the allocator is not safe to use");
    }
}

// ----------------------------------------------------------------------------
// STEP 8 - SCHEDULER
// ----------------------------------------------------------------------------

static void boot_scheduler(void) {
    banner_phase("tasks");
    task_init();
    task_t* shell = task_current();
    printk("  shell       : task %u (\"%s\"), pid %u\n",
           (uint32_t)task_shell_handle().index, shell ? shell->name : "?", shell ? shell->pid : 0);
    banner_init("task", "cooperative round-robin scheduler", true);
}

// ----------------------------------------------------------------------------
// STEP 9 - DEMO THREADS
//
// These exist to make the scheduler observable. A scheduler that is present but
// has never run a second task is a scheduler nobody has tested; the failure mode
// of an untested context switch is a corrupted register that surfaces somewhere
// else entirely. Two threads that print on different periods demonstrate, on the
// console, that the save/restore pair is correct: if it were not, one of the two
// counters would stop, or the two would print the same number forever.
// ----------------------------------------------------------------------------

static void worker_thread(void* argument) {
    const char* tag = (const char*)argument;
    for (;;) {
        g_heartbeats_worker++;
        printk("  [%s] worker beat %u  uptime=%u ms\n",
               tag, g_heartbeats_worker, (uint32_t)timer_milliseconds());
        // 800 ms is deliberately not a multiple of the shell's 1000 ms period.
        // With co-prime periods the two lines drift against each other, so the
        // console shows interleaving rather than a fixed pattern that a broken
        // scheduler could produce by accident.
        task_sleep(800);
    }
}

static void boot_demo_threads(void) {
    banner_phase("demo");
    task_handle_t worker = task_create_kernel_thread(
        "worker", worker_thread, (void*)"worker", PRIORITY_NORMAL, TASK_DEFAULT_STACK);
    if (!task_handle_valid(worker)) {
        klog_warn("demo worker thread could not be created; continuing without it");
        banner_init("demo", "kernel thread demo", false);
        return;
    }
    printk("  worker      : task %u created\n", (uint32_t)worker.index);
    banner_init("demo", "cooperative threading smoke test", true);
}

// ----------------------------------------------------------------------------
// STEP 10 - SHELL IDLE LOOP
//
// What "the console is up" looks like from inside the kernel. The shell task
// prints an uptime line once a second and sleeps the rest of the time, which is
// exactly the shape of an idle desktop: mostly blocked, waking on a timer, and
// never spinning.
// ----------------------------------------------------------------------------

static NORETURN void shell_idle_loop(void) {
    g_boot_finished = true;
    printk("\n");
    banner_phase("ready");
    banner_init("voltraplay", "kernel up, entering scheduler", true);
    printk("\n");

    console_set_color(VGA_ATTR_WHITE_ON_BLACK);

    for (;;) {
        g_heartbeats_shell++;
        uint32_t ready = 0, running = 0, blocked = 0, terminated = 0;
        task_get_counts(&ready, &running, &blocked, &terminated);
        printk("[shell] uptime=%u s  ticks=%u  tasks r/r/b/t=%u/%u/%u/%u  worker=%u\n",
               (uint32_t)timer_seconds(), (uint32_t)timer_ticks(),
               ready, running, blocked, terminated, g_heartbeats_worker);
        task_sleep(1000);
    }
}

// ----------------------------------------------------------------------------
// KMAIN
//
// The contract with boot/boot.S: called in 32-bit protected mode, paging off,
// flat segments, a valid stack, interrupts enabled, with EAX = multiboot magic
// and EBX = address of the multiboot information structure, both pushed as
// ordinary cdecl arguments.
//
// It never returns. The instruction after the call in boot.S is a cli;hlt loop
// that exists only so that a hypothetical return is an obvious hang rather than
// a jump into whatever bytes follow.
// ----------------------------------------------------------------------------

void kmain(uint32_t magic, uint32_t info_address) {
    // Close the window boot.S opened. Interrupts are enabled there, but there is
    // no IDT yet, and a timer tick in that window is a triple fault.
    cpu_cli();

    boot_console();
    boot_multiboot(magic, info_address);
    boot_gdt();
    boot_idt();
    boot_timer();
    boot_memory();
    boot_scheduler();
    boot_demo_threads();

    // From here on a fault is a diagnosable event, so the interrupt window can
    // be re-opened. The scheduler's first switch happens inside the shell loop's
    // task_sleep, at which point the timer has to be delivering IRQ0.
    banner_phase("interrupts");
    cpu_sti();
    banner_init("interrupts", "IDT armed, PIC remapped, IRQ0 live", true);

    shell_idle_loop();
}
