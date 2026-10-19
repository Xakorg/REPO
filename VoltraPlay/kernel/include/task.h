/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - TASK AND PROCESS MODEL
 * ============================================================================
 *
 * VoltraPlay is a console, and the thing that makes a console a console rather
 * than a program launcher is what happens when a program misbehaves. This
 * header describes the model that makes that answer possible.
 *
 * THE THREE LEVELS OF TRUST
 *
 *   ring 0  the kernel. One address space. Can do anything. If it faults,
 *           there is nothing to fall back to and the console halts.
 *
 *   ring 3  a cartridge. Its own address space, its own page tables, no I/O
 *           ports, no kernel data structures reachable. If it faults, it dies
 *           and nothing else notices.
 *
 *   the shell, the store, and the account system are ring 3 too, but they are
 *   signed by Voltra, so they are trusted with capabilities the store cannot
 *   grant itself.
 *
 * The distinction between "signed by Voltra" and "signed by anyone" is enforced
 * by the VMX loader, not by this file. This file is what happens after a
 * process is running.
 *
 * WHY A COOPERATIVE SCHEDULER FIRST
 *
 * The first scheduler here is round-robin, driven by the timer interrupt. It is
 * not preemptive in the sense of being able to stop a task that is spinning in
 * a tight loop without interrupts, because that requires a timer that can
 * deliver an interrupt regardless of what the CPU is doing, and that is the next
 * step, not this one.
 *
 * The reason to start cooperative rather than trying preemptive immediately is
 * that a preemptive scheduler needs a correct ring 3 entry path, a correct
 * stack switch, and a correct context switch all at once. Getting any of the
 * three wrong does not fail loudly; it corrupts a register and the failure
 * surfaces somewhere else entirely. Building the three in that order, each
 * verified on its own, is slower and it is the only way to know which one is
 * broken when something is.
 *
 * WHAT A CARTRIDGE NEVER GETS
 *
 * No interrupt registration. No port access. No page table of its own unless
 * the VMX header asks for one. No kernel handle that is not explicitly passed
 * through the syscall gate. A cartridge that faults is a normal event; the
 * console does not reboot, and the player is not shown a stack trace.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_TASK_H
#define VOLTRAPLAY_TASK_H

#include "vtypes.h"
#include "idt.h"

// ----------------------------------------------------------------------------
// LIMITS
//
// These are compile-time so a task slot array can be static, and so the whole
// task table fits in known BSS rather than growing on the heap during boot.
// A handheld has a fixed amount of RAM and a fixed number of things that can
// usefully be running at once: the shell, one game, the store downloader, and
// the audio mixer. Sixty-four is generous for all of those plus a shell
// utility, and it means the task table is 64 * sizeof(task_t) of BSS.
// ----------------------------------------------------------------------------

#define TASK_MAX_TASKS        64
#define TASK_NAME_SIZE        32
#define TASK_DEFAULT_STACK    (16 * 1024)     // 16KB
#define TASK_KERNEL_STACK     (32 * 1024)     // 32KB for ring 3 entries
#define TASK_MAX_OPEN_FILES   16
#define TASK_MAX_WAITERS      8

// ----------------------------------------------------------------------------
// TASK STATE
//
// A task is runnable, blocked, or terminated. There is no "suspended" state
// because nothing in VoltraPlay ever needs one: the shell switching to the
// store is a context switch, not a suspension, and the store downloading in the
// background is a runnable task that yields.
//
// The distinction between blocked and terminated matters because a blocked task
// still owns memory and a terminated task has had it reclaimed. Conflating them
// is how a task table ends up with slots that are both occupied and reusable.
// ----------------------------------------------------------------------------

typedef enum {
    TASK_UNUSED = 0,       // slot is free
    TASK_READY,            // runnable, waiting for the scheduler
    TASK_RUNNING,          // currently on the CPU
    TASK_BLOCKED,          // waiting on an event; not runnable
    TASK_TERMINATED,       // dead; slot will be recycled
    TASK_ZOMBIE            // dead, waiting for its parent to reap it
} task_state_t;

// Why a task is blocked. Kept separate from the state so a blocked task can say
// what it is waiting for, which is what turns "the console froze" into "the
// store is waiting on the network and the game is waiting on the store".
typedef enum {
    WAIT_NONE = 0,
    WAIT_TIMER,            // a sleep expired
    WAIT_KEY,              // input available
    WAIT_EVENT,            // a one-shot signal from another task
    WAIT_SEMAPHORE,        // a resource became available
    WAIT_CHILD,            // waiting for a child to terminate
    WAIT_IO                // waiting for a storage or network operation
} wait_reason_t;

// ----------------------------------------------------------------------------
// TASK PRIORITY
//
// Four levels, not a 0-255 range. A 256-level priority scheme on a system that
// runs one game at a time is a way to make the audio mixer starve behind a
// foreground redraw. What matters here is that the mixer and the input thread
// cannot be starved by anything, and that needs three guarantees rather than
// fine-grained priorities:
//
//   audio   cannot be delayed by more than one buffer period. A late audio
//           buffer is an audible click; a late input poll is not.
//   input   must run before any task that reads input, or a button press is
//           missed.
//   normal  the shell and everything a game calls into.
//   idle    background downloads, thumbnail generation, telemetry flush.
//
// A task in a higher priority class runs until it blocks or yields. It is not a
// timeslice, which is what makes the guarantee above hold.
// ----------------------------------------------------------------------------

typedef enum {
    PRIORITY_IDLE = 0,
    PRIORITY_NORMAL = 1,
    PRIORITY_INPUT = 2,
    PRIORITY_AUDIO = 3
} task_priority_t;

// ----------------------------------------------------------------------------
// TASK IDENTIFIERS
//
// A task is referred to by a slot index plus a generation counter. The index
// alone is not enough: a slot that has been freed and reused would make a
// handle held by the shell refer to a completely different task, and the shell
// would then signal the wrong process. The generation makes a stale handle
// detectable instead of dangerous.
// ----------------------------------------------------------------------------

typedef struct PACKED {
    uint16_t index;          // slot in the task table
    uint16_t generation;     // incremented each time the slot is recycled
} task_handle_t;

#define TASK_HANDLE_NONE ((task_handle_t){ 0xFFFF, 0 })

static inline bool task_handle_valid(task_handle_t handle) {
    return handle.index < TASK_MAX_TASKS;
}

static inline bool task_handle_equal(task_handle_t a, task_handle_t b) {
    return a.index == b.index && a.generation == b.generation;
}

// ----------------------------------------------------------------------------
// REGISTERS
//
// What the scheduler saves and restores. Deliberately not the full CPU state:
// FPU state is not saved per task because VoltraPlay has one FPU and the audio
// mixer is the only thing that uses it, and the kernel serialises access.
//
// MMX and the x87 stack are per-task in hardware but shared through the TSS in
// practice on a 32-bit system. Saving them would need FXSAVE/FXRSTOR, which is
// available on any processor VoltraPlay targets, but it costs 512 bytes a task
// and no VoltraPlay task other than the mixer has live float state. If a game
// ever needs floats, this is the struct that gains an fx_save pointer.
// ----------------------------------------------------------------------------

typedef struct PACKED {
    uint32_t eax, ebx, ecx, edx;
    uint32_t esi, edi, ebp, esp;
    uint32_t eip, eflags;
    uint16_t cs, ds, es, fs, gs, ss;
    // FS base, used for thread-local storage. A 32-bit kernel gives each task
    // its own FS base pointing at a per-task block, which is how a game gets
    // per-instance state without a syscall.
    uint32_t fs_base;
} task_registers_t;

// ----------------------------------------------------------------------------
// WAKE REASON
//
// What a blocked task is waiting for, so it can be woken by the right thing.
// One task can wait on one thing at a time; a task that needs to wait on several
// must use a completion object rather than several WAIT entries, because the
// alternative is a wakeup that only clears one condition and leaves the task
// blocked on the other with no record of why.
// ----------------------------------------------------------------------------

typedef struct PACKED {
    wait_reason_t reason;
    uint32_t      object_id;     // timer, input device, semaphore, or child
    uint64_t      deadline_ms;   // for WAIT_TIMER
} task_wait_t;

// ----------------------------------------------------------------------------
// FAULT CLASSIFICATION PASSED IN FROM isr.c
//
// Duplicated here as a plain enum rather than included from isr.h, because
// task.h is included by isr.h's own translation unit and the include would be
// circular. The two must agree; the comment on the enum says so.
// ----------------------------------------------------------------------------

typedef enum {
    TASK_FAULT_NONE = 0,
    TASK_FAULT_KERNEL,
    TASK_FAULT_GAME,
    TASK_FAULT_HARDWARE,
    TASK_FAULT_RECOVERABLE
} task_fault_class_t;

// ----------------------------------------------------------------------------
// TASK CONTROL BLOCK
// ----------------------------------------------------------------------------

typedef struct {
    bool           in_use;
    uint16_t       generation;
    uint32_t       pid;                  // process id, stable for the lifetime
    char           name[TASK_NAME_SIZE];

    task_state_t   state;
    task_priority_t priority;
    wait_reason_t   wait_reason;
    uint32_t        wait_object;

    task_registers_t regs;

    // The kernel stack used when this task is interrupted from ring 3. The CPU
    // loads this from the TSS's esp0 field, so it must be a real, mapped stack
    // before the task is made runnable. Zero until then.
    uint32_t       kernel_stack_bottom;
    uint32_t       kernel_stack_top;
    uint32_t       kernel_stack_size;

    // Scheduling counters.
    uint64_t       runtime_ticks;        // how long it has actually run
    uint64_t       scheduled_count;      // how many times it has been chosen
    uint32_t       quantum_remaining;    // ticks left in the current slice
    uint32_t       wake_tick;            // for WAIT_TIMER

    // Ring 3 execution context. Only meaningful for a cartridge.
    uint32_t       user_stack_bottom;
    uint32_t       user_stack_top;
    uint32_t       page_directory;       // physical address of its page tables
    bool           has_address_space;    // false: shares the kernel's

    // Parent and children, for the shell to know what a task belongs to.
    task_handle_t  parent;
    uint32_t       child_count;

    // Open handles, so terminating a task can close everything it held rather
    // than leaking a file handle or an audio channel.
    uint32_t       open_files[TASK_MAX_OPEN_FILES];
    uint32_t       open_file_count;
} task_t;

// ----------------------------------------------------------------------------
// SCHEDULER API
// ----------------------------------------------------------------------------

// Bring up the scheduler. Allocates the initial kernel stack for the shell
// context, installs the timer handler, and makes the current context the first
// task. Called once, after the heap and the timer exist.
void task_init(void);

// Create a task. 'entry' is the ring 3 entry point for a cartridge or the ring 0
// entry for a kernel thread. 'user_arg' is passed as the single argument,
// following the SysV i386 convention where a function taking one int argument
// reads it from the stack rather than a register.
//
// Returns TASK_HANDLE_NONE on failure and explains why in the boot log, because
// a cartridge that will not start and a cartridge that started and immediately
// failed look identical from the shell.
task_handle_t task_create(const char* name,
                          void (*entry)(void*),
                          void* user_arg,
                          task_priority_t priority,
                          uint32_t stack_size,
                          bool is_user_process);

// Create a ring 0 thread. Kernel threads are trusted: they get the kernel's
// address space, they may touch port I/O, and a fault in one is a kernel bug.
task_handle_t task_create_kernel_thread(const char* name,
                                        void (*entry)(void*),
                                        void* user_arg,
                                        task_priority_t priority,
                                        uint32_t stack_size);

// Terminate a task and reclaim everything it held. If the task being terminated
// is the caller, this does not return: it switches to the scheduler.
NORETURN void task_exit(int exit_code);

// Terminate a task from outside it. Used by the fault path and by the shell
// when the player returns to the home menu.
void task_terminate(task_handle_t handle, int exit_code);

// Block until a timer expires. The scheduler must not choose this task until
// the deadline. This is the sleep a game calls between frames.
void task_sleep(uint64_t milliseconds);

// Block until a signal arrives. The caller must be runnable before this is
// called; there is no atomic test-and-block here because the window between
// the test and the block is exactly where a missed signal goes.
void task_wait_event(uint32_t object_id);

// Signal a task that is blocked on an object. Returns false if no such task is
// blocked, which is normal when a signal arrives for something that has already
// been handled and is not an error.
bool task_signal(uint32_t object_id);

// Yield the CPU. Unlike task_sleep, this does not consume a full tick of the
// calling task's time budget: it moves to the back of its own priority class.
void task_yield(void);

// Called by the scheduler when this task next runs after being woken. Lets a
// task distinguish a timeout from an ordinary wakeup without reading its own
// state, which is the only race-free way to do it.
wait_reason_t task_wait_resume_reason(void);

// ----------------------------------------------------------------------------
// FAULT HANDLING
// ----------------------------------------------------------------------------

// Called by isr.c when a fault is classified as coming from ring 3. This does
// not return: the game has no valid frame to resume into, because the
// instruction that faulted is the one that would have continued it.
//
// The contract is load-bearing. Returning would re-execute the faulting
// instruction forever, which presents as a console with the fan spinning and no
// way to get a debugger to it. Every path out of this function ends in a
// context switch or a panic, and the code says which.
void task_handle_fault(interrupt_frame_t* frame, task_fault_class_t classification);

// ----------------------------------------------------------------------------
// INTROSPECTION
// ----------------------------------------------------------------------------

// Pointer to a task, or NULL if the handle is stale. The generation check is
// what makes a handle held across a task exit safe to pass here.
task_t* task_get(task_handle_t handle);

task_t* task_current(void);

// The next runnable task in the current priority class, without switching to
// it. The scheduler calls this; nothing else should.
task_t* task_pick_next(void);

// How many tasks are in each state. The shell's task list and the boot log both
// come from this rather than from walking the table themselves, so the counts
// cannot disagree.
void task_get_counts(uint32_t* ready, uint32_t* running,
                     uint32_t* blocked, uint32_t* terminated);

// Print the whole task table. Called on panic and from the kernel debug menu.
void task_dump(void);

// The handle of the shell, which is task 0 and is created by task_init. The
// syscall layer uses it to tell "a cartridge asked for something" apart from
// "the shell asked for something", because the two get different permissions.
task_handle_t task_shell_handle(void);

// The current task's ring 3 page directory, or 0 if it shares the kernel's.
// The page fault handler needs this to know whether a fault should be resolved
// by allocating a page for this process or by killing it.
uint32_t task_current_page_directory(void);

#endif /* VOLTRAPLAY_TASK_H */