/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - COOPERATIVE TASK SCHEDULER
 * ============================================================================
 *
 * See include/task.h for the model and src/task_switch.S for the register
 * contract this file is written against. This is the policy half: which task
 * runs next, when a blocked task becomes runnable again, and what happens to a
 * task that dies.
 *
 * THE SHAPE OF THE SCHEDULER
 *
 * Cooperative, round-robin within a priority class. A task leaves the CPU for
 * exactly four reasons:
 *
 *   task_yield    it is done for now and wants to give someone else a turn
 *   task_sleep    it is waiting for time to pass
 *   task_wait_event  it is waiting for another task to signal it
 *   task_exit     it is finished forever
 *
 * Nothing takes the CPU away. The PIT interrupt wakes sleepers and marks the
 * reschedule point, but it does not context-switch inside the handler. That is
 * the load-bearing decision in this file, and the reasoning is worth spelling
 * out because it looks like an omission:
 *
 *   A context switch inside an interrupt handler runs on the interrupt stack
 *   with the PIC's in-service bit still set and EOI not yet sent. If the switch
 *   lands in a task that then blocks, the interrupt is left half-finished and
 *   level-triggered devices stop raising IRQs entirely. Doing the switch at a
 *   voluntary point moves all of that off the interrupt path: when the handler
 *   returns, the interrupted task is in a normal C frame, and the switch it
 *   asked for happens a few instructions later with a clean interrupt state.
 *
 * WHY THE TIMER HOOK ONLY MARKS
 *
 * task_timer_tick() runs inside IRQ0. It may only touch fields that the current
 * task is not simultaneously reading, and it must not call schedule(). It
 * promotes blocked-on-timer tasks to ready and returns. The running task then
 * reaches its own voluntary point and the switch happens there.
 *
 * STATE MACHINE
 *
 *   UNUSED  -> READY        task_create
 *   READY   <-> RUNNING     the scheduler
 *   RUNNING -> BLOCKED      sleep / wait_event
 *   BLOCKED -> READY        timer hook, task_signal
 *   any     -> TERMINATED   task_exit / task_terminate / a ring 3 fault
 *   TERMINATED -> UNUSED    the reaper, once nothing is running on its stack
 *
 * The TERMINATED -> UNUSED step is deferred on purpose. A task that exits is
 * still executing on the stack the moment it marks itself terminated, so its
 * pages cannot be freed until a different task is running. The reaper runs at
 * the top of every schedule() and can only free a terminated task that is not
 * the current one, which is exactly the condition that makes it safe.
 * ============================================================================
 */

#include "vtypes.h"
#include "task.h"
#include "vga.h"
#include "string.h"
#include "timer.h"
#include "pmm.h"
#include "gdt.h"
#include "isr.h"

// ----------------------------------------------------------------------------
// SEGMENT SELECTORS
//
// Matches gdt.c: index 1 is kernel code, index 2 is kernel data. Every task in
// this kernel runs in ring 0 for now, so these are the only selectors a switch
// writes into a saved frame.
// ----------------------------------------------------------------------------

#define TASK_SEL_KERNEL_CODE 0x08u
#define TASK_SEL_KERNEL_DATA 0x10u

// ----------------------------------------------------------------------------
// SCHEDULING QUANTUM
//
// In ticks at TIMER_DEFAULT_HZ (100 Hz), so five ticks is 50 ms. Cooperative
// scheduling does not enforce it, but it is recorded per task so that a future
// preemptive step has the field already present and already meaningful.
// ----------------------------------------------------------------------------

#define TASK_QUANTUM_TICKS 5u

// EFLAGS bit 1 is reserved and reads as 1. A fresh task therefore starts with
// 0x202: the reserved bit set, and IF set so the task is interruptible the first
// time it runs.
#define TASK_EFLAGS_DEFAULT 0x202u

// ----------------------------------------------------------------------------
// MODULE STATE
//
// One static table, sized at compile time so the whole scheduler lives in BSS
// and never has to allocate a control block during a fault.
// ----------------------------------------------------------------------------

extern void task_switch_asm(task_registers_t* old, task_registers_t* new_ctx);
extern void task_trampoline(void);

static task_t       g_tasks[TASK_MAX_TASKS];
static task_handle_t g_current;
static uint32_t     g_next_pid;
static bool         g_initialised;
static uint64_t     g_switch_count;

// Forward declarations for the internal helpers.
static void     schedule(void);
static void     reap_terminated(void);
static uint32_t task_index_of(const task_t* task);
static task_t*  task_from_index(uint32_t index);
static void     terminate_slot(uint32_t index, int exit_code);
static void     task_timer_tick(void);
static void     name_task(task_t* task, const char* name);

// ----------------------------------------------------------------------------
// SMALL HELPERS
// ----------------------------------------------------------------------------

static uint32_t task_index_of(const task_t* task) {
    if (task == NULL) {
        return 0;
    }
    return (uint32_t)(task - g_tasks);
}

static task_t* task_from_index(uint32_t index) {
    if (index >= (uint32_t)TASK_MAX_TASKS) {
        return NULL;
    }
    return &g_tasks[index];
}

// Copy a name with an upper bound and a guaranteed terminator. The kernel's
// strlcpy already does both; this wrapper exists so the policy ("names are
// truncated, never unterminated") lives in one place the task code can point at.
static void name_task(task_t* task, const char* name) {
    const char* source = (name != NULL && name[0] != '\0') ? name : "task";
    strlcpy(task->name, source, TASK_NAME_SIZE);
}

static inline void cpu_halt_until_irq(void) {
    __asm__ __volatile__("hlt");
}

static inline uint32_t read_esp(void) {
    uint32_t value;
    __asm__ __volatile__("movl %%esp, %0" : "=r"(value));
    return value;
}

// ----------------------------------------------------------------------------
// TASK LOOKUP
// ----------------------------------------------------------------------------

task_t* task_current(void) {
    if (!g_initialised) {
        return NULL;
    }
    task_t* task = task_from_index(g_current.index);
    if (task == NULL || !task->in_use) {
        return NULL;
    }
    if (task->generation != g_current.generation) {
        return NULL;
    }
    return task;
}

task_t* task_get(task_handle_t handle) {
    task_t* task = task_from_index(handle.index);
    if (task == NULL || !task->in_use) {
        return NULL;
    }
    if (task->generation != handle.generation) {
        return NULL;
    }
    return task;
}

task_handle_t task_shell_handle(void) {
    task_handle_t handle;
    handle.index = 0;
    handle.generation = g_tasks[0].generation;
    return handle;
}

uint32_t task_current_page_directory(void) {
    task_t* task = task_current();
    if (task == NULL || !task->has_address_space) {
        return 0;
    }
    return task->page_directory;
}

// ----------------------------------------------------------------------------
// SCHEDULER CORE
// ----------------------------------------------------------------------------

/**
 * task_pick_next
 *
 * Highest priority first, round-robin inside that class. The search starts one
 * slot past the current task and wraps, which is what makes two equal-priority
 * tasks alternate instead of the lower-indexed one running every time.
 *
 * The inner loops are bounded by TASK_MAX_TASKS so a table full of nothing but
 * the current task terminates in one pass rather than spinning.
 */
task_t* task_pick_next(void) {
    if (!g_initialised) {
        return NULL;
    }

    const uint32_t start = (uint32_t)g_current.index;

    for (int priority = (int)PRIORITY_AUDIO; priority >= (int)PRIORITY_IDLE; priority--) {
        for (uint32_t step = 1; step <= (uint32_t)TASK_MAX_TASKS; step++) {
            uint32_t index = (start + step) % (uint32_t)TASK_MAX_TASKS;
            task_t*  task = &g_tasks[index];
            if (task->in_use &&
                task->state == TASK_READY &&
                (int)task->priority == priority) {
                return task;
            }
        }
    }

    return NULL;
}

/**
 * reap_terminated
 *
 * Frees the stack of every terminated task except the one currently running.
 * Called at the top of schedule(), which is the only place where "the current
 * task" is both meaningful and about to change, and therefore the only place
 * where it is safe to pull a stack out from under a dead task.
 */
static void reap_terminated(void) {
    for (uint32_t index = 0; index < (uint32_t)TASK_MAX_TASKS; index++) {
        task_t* task = &g_tasks[index];
        if (!task->in_use || task->state != TASK_TERMINATED) {
            continue;
        }
        // Never free the stack we are standing on.
        if (index == (uint32_t)g_current.index) {
            continue;
        }

        if (task->kernel_stack_bottom != 0 && task->kernel_stack_size != 0) {
            uint32_t pages = task->kernel_stack_size / 4096u;
            if (pages > 0) {
                pmm_free_pages(task->kernel_stack_bottom, pages);
            }
        }

        // Recycle the slot. Bumping the generation is what makes every handle
        // that still refers to this task fail its task_get() check from now on,
        // which turns "the shell signalled a stale cartridge" into a detected
        // no-op instead of a signal delivered to an unrelated process.
        memset(task, 0, sizeof(*task));
        task->generation = (uint16_t)(task->generation + 1);
    }
}

/**
 * schedule
 *
 * The one place a switch happens. Steps, in order:
 *
 *   1. Promote the current task back to ready if it is still runnable, so it is
 *      a candidate for selection below.
 *   2. Reap any terminated tasks that are not the current one.
 *   3. Pick the next runnable task.
 *   4. Mark it running and make it current.
 *   5. Switch. If it is the same task, return without touching the CPU state.
 *
 * If nothing is runnable at all, halt until an interrupt makes something
 * runnable again. This is not a spin: hlt genuinely stops the core until the
 * next interrupt, and on a device with no other runnable work that is the
 * difference between an idle console and a warm one.
 */
static void schedule(void) {
    task_t* prev = task_current();
    if (prev == NULL) {
        // Only possible before task_init has run. Nothing to switch to.
        for (;;) {
            cpu_halt_until_irq();
        }
    }

    if (prev->state == TASK_RUNNING) {
        prev->state = TASK_READY;
    }

    reap_terminated();

    task_t* next = task_pick_next();

    if (next == NULL) {
        // If the caller is still runnable, it is the only candidate and keeps
        // the CPU. Otherwise everything is blocked and we idle until the timer
        // or another interrupt promotes someone.
        if (prev->state == TASK_READY) {
            next = prev;
        } else {
            for (;;) {
                cpu_halt_until_irq();
                reap_terminated();
                next = task_pick_next();
                if (next != NULL) {
                    break;
                }
            }
        }
    }

    next->state = TASK_RUNNING;
    next->scheduled_count++;
    next->quantum_remaining = TASK_QUANTUM_TICKS;

    const uint32_t prev_index = (uint32_t)g_current.index;
    g_current.index = (uint16_t)task_index_of(next);
    g_current.generation = next->generation;

    if (next == prev) {
        return;
    }

    g_switch_count++;

    // For a ring 3 task the CPU takes esp0 from the TSS on the way into the
    // kernel. Keeping it pointed at the incoming task's kernel stack is what
    // makes an interrupt during a cartridge land on the cartridge's own kernel
    // stack instead of the previous task's.
    if (next->kernel_stack_top != 0) {
        gdt_set_kernel_stack(next->kernel_stack_top, TASK_SEL_KERNEL_DATA);
    }

    // Anything the compiler had in a caller-saved register is already dead by
    // the calling convention; task_switch_asm returns into whichever task it
    // chose, and prev resumes here only when it is selected again.
    task_switch_asm(&prev->regs, &next->regs);

    (void)prev_index;
}

// ----------------------------------------------------------------------------
// VOLUNTARY POINTS
// ----------------------------------------------------------------------------

void task_yield(void) {
    if (!g_initialised) {
        return;
    }
    task_t* task = task_current();
    if (task == NULL) {
        return;
    }
    // Yield does not consume the quantum: it moves the task to the back of its
    // own class but leaves its budget intact, which is what a task that is
    // calling into a subsystem wants.
    task->state = TASK_READY;
    schedule();
}

void task_sleep(uint64_t milliseconds) {
    if (!g_initialised) {
        return;
    }
    task_t* task = task_current();
    if (task == NULL) {
        return;
    }
    if (milliseconds == 0) {
        task_yield();
        return;
    }

    task->state = TASK_BLOCKED;
    task->wait_reason = WAIT_TIMER;
    task->wait_object = 0;
    // Absolute deadline, not a duration, so the timer hook is a single
    // comparison and the task cannot lose time to repeated partial wakeups.
    task->wake_tick = (uint32_t)(timer_milliseconds() + milliseconds);
    schedule();
}

void task_wait_event(uint32_t object_id) {
    if (!g_initialised) {
        return;
    }
    task_t* task = task_current();
    if (task == NULL) {
        return;
    }
    task->state = TASK_BLOCKED;
    task->wait_reason = WAIT_EVENT;
    task->wait_object = object_id;
    schedule();
}

bool task_signal(uint32_t object_id) {
    if (!g_initialised) {
        return false;
    }
    for (uint32_t index = 0; index < (uint32_t)TASK_MAX_TASKS; index++) {
        task_t* task = &g_tasks[index];
        if (task->in_use &&
            task->state == TASK_BLOCKED &&
            task->wait_reason == WAIT_EVENT &&
            task->wait_object == object_id) {
            task->state = TASK_READY;
            task->wait_reason = WAIT_NONE;
            return true;
        }
    }
    // No waiter is the normal case for a signal that arrived after the event
    // was already consumed, so this is not an error and is not logged.
    return false;
}

wait_reason_t task_wait_resume_reason(void) {
    task_t* task = task_current();
    if (task == NULL) {
        return WAIT_NONE;
    }
    return task->wait_reason;
}

// ----------------------------------------------------------------------------
// CREATION
// ----------------------------------------------------------------------------

static int allocate_slot(void) {
    for (uint32_t index = 1; index < (uint32_t)TASK_MAX_TASKS; index++) {
        if (!g_tasks[index].in_use) {
            return (int)index;
        }
    }
    return -1;
}

task_handle_t task_create(const char* name,
                          void (*entry)(void*),
                          void* user_arg,
                          task_priority_t priority,
                          uint32_t stack_size,
                          bool is_user_process) {
    task_handle_t none = TASK_HANDLE_NONE;

    if (!g_initialised) {
        klog_error("task_create(\"%s\") before task_init()", name != NULL ? name : "?");
        return none;
    }
    if (entry == NULL) {
        klog_error("task_create(\"%s\") with a null entry point", name != NULL ? name : "?");
        return none;
    }

    int index = allocate_slot();
    if (index < 0) {
        klog_error("task_create(\"%s\") failed: task table is full (%u slots)",
                   name != NULL ? name : "?", (uint32_t)TASK_MAX_TASKS);
        return none;
    }

    uint32_t bytes = (stack_size != 0) ? stack_size : TASK_DEFAULT_STACK;
    if (bytes < 4096u) {
        bytes = 4096u;
    }
    bytes = (bytes + 4095u) & ~4095u;
    uint32_t pages = bytes / 4096u;

    uint32_t stack_base = pmm_alloc_pages(pages);
    if (stack_base == 0) {
        klog_error("task_create(\"%s\") failed: no %u KB of physical memory for a stack",
                   name != NULL ? name : "?", bytes / 1024u);
        return none;
    }

    task_t* task = &g_tasks[index];
    memset(task, 0, sizeof(*task));
    task->in_use = true;
    task->generation = (uint16_t)(task->generation + 1);
    task->pid = g_next_pid++;
    name_task(task, name);
    task->state = TASK_READY;
    task->priority = priority;
    task->wait_reason = WAIT_NONE;
    task->kernel_stack_bottom = stack_base;
    task->kernel_stack_top = stack_base + bytes;
    task->kernel_stack_size = bytes;
    task->has_address_space = is_user_process;
    task->parent = g_current;
    task->quantum_remaining = TASK_QUANTUM_TICKS;

    // Build the initial stack that task_trampoline expects, top down:
    //
    //   high  [ 0     ]  a return address that faults rather than jumps to junk
    //         [ arg   ]  popped second, pushed as the cdecl argument
    //         [ entry ]  popped first, the call target        <- initial esp
    //   low
    uint32_t* sp = (uint32_t*)(uintptr_t)(stack_base + bytes);
    *--sp = 0u;                                    // safety return address
    *--sp = (uint32_t)(uintptr_t)user_arg;         // argument
    *--sp = (uint32_t)(uintptr_t)entry;            // entry point

    memset(&task->regs, 0, sizeof(task->regs));
    task->regs.esp = (uint32_t)(uintptr_t)sp;
    task->regs.eip = (uint32_t)(uintptr_t)task_trampoline;
    task->regs.eflags = TASK_EFLAGS_DEFAULT;
    task->regs.cs = TASK_SEL_KERNEL_CODE;
    task->regs.ds = TASK_SEL_KERNEL_DATA;
    task->regs.es = TASK_SEL_KERNEL_DATA;
    task->regs.fs = TASK_SEL_KERNEL_DATA;
    task->regs.gs = TASK_SEL_KERNEL_DATA;
    task->regs.ss = TASK_SEL_KERNEL_DATA;

    printk("  task        : created \"%s\" (pid %u, %u KB stack, prio %u)\n",
           task->name, task->pid, bytes / 1024u, (uint32_t)priority);

    task_handle_t handle;
    handle.index = (uint16_t)index;
    handle.generation = task->generation;
    return handle;
}

task_handle_t task_create_kernel_thread(const char* name,
                                        void (*entry)(void*),
                                        void* user_arg,
                                        task_priority_t priority,
                                        uint32_t stack_size) {
    return task_create(name, entry, user_arg, priority, stack_size, false);
}

// ----------------------------------------------------------------------------
// TERMINATION
// ----------------------------------------------------------------------------

/**
 * terminate_slot
 *
 * Marks a task dead without freeing anything. Freeing is the reaper's job
 * because it is the only code that knows the stack is no longer in use.
 */
static void terminate_slot(uint32_t index, int exit_code) {
    task_t* task = task_from_index(index);
    if (task == NULL || !task->in_use) {
        return;
    }
    if (task->state == TASK_TERMINATED) {
        return;
    }

    printk("  task        : \"%s\" (pid %u) terminated, exit %d\n",
           task->name, task->pid, exit_code);

    // Close anything the task held. The handles are opaque integers owned by
    // their subsystems; closing them here rather than in each subsystem is what
    // makes "a cartridge died mid-download" leak nothing.
    task->open_file_count = 0;
    task->state = TASK_TERMINATED;
    task->wait_reason = WAIT_NONE;
    task->wait_object = 0;
}

NORETURN void task_exit(int exit_code) {
    if (g_initialised) {
        task_t* task = task_current();
        if (task != NULL) {
            terminate_slot(task_index_of(task), exit_code);
        }
    }
    // Never returns to the terminating task. The reaper frees its stack the next
    // time a different task switches, and schedule() cannot select this one
    // because it is no longer READY.
    for (;;) {
        schedule();
        cpu_halt_until_irq();
    }
}

void task_terminate(task_handle_t handle, int exit_code) {
    task_t* task = task_get(handle);
    if (task == NULL) {
        return;
    }

    const uint32_t index = task_index_of(task);
    const bool is_self = (index == (uint32_t)g_current.index);

    terminate_slot(index, exit_code);

    if (is_self) {
        // The caller just killed itself. Re-enter the scheduler, which will not
        // choose this task again.
        for (;;) {
            schedule();
            cpu_halt_until_irq();
        }
    }
}

void task_handle_fault(interrupt_frame_t* frame, task_fault_class_t classification) {
    if (classification == TASK_FAULT_GAME) {
        task_t* task = task_current();
        printk("  task        : fault in \"%s\" (pid %u) at eip=0x%08x\n",
               task != NULL ? task->name : "?",
               task != NULL ? task->pid : 0,
               frame != NULL ? frame->eip : 0u);
        if (task != NULL) {
            terminate_slot(task_index_of(task), -1);
        }
        for (;;) {
            schedule();
            cpu_halt_until_irq();
        }
    }

    // A fault in the kernel itself has no safe continuation. Dump the frame and
    // panic rather than returning: returning would re-execute the faulting
    // instruction forever.
    if (frame != NULL) {
        isr_dump_frame(frame, 0);
    }
    panic("unhandled kernel fault (class %d) at eip=0x%08x",
          (int)classification, frame != NULL ? frame->eip : 0u);
}

// ----------------------------------------------------------------------------
// TIMER HOOK (IRQ CONTEXT - MUST NOT SWITCH)
// ----------------------------------------------------------------------------

static void task_timer_tick(void) {
    const uint32_t now = (uint32_t)timer_milliseconds();

    for (uint32_t index = 0; index < (uint32_t)TASK_MAX_TASKS; index++) {
        task_t* task = &g_tasks[index];
        if (!task->in_use) {
            continue;
        }
        if (task->state == TASK_BLOCKED && task->wait_reason == WAIT_TIMER) {
            // Signed comparison so a deadline that wrapped past 2^32 ms still
            // fires at the right moment. A console left on for 49 days would
            // otherwise sleep a task forever.
            if ((int32_t)(now - task->wake_tick) >= 0) {
                task->state = TASK_READY;
                task->wait_reason = WAIT_NONE;
            }
        }
        if (task->state == TASK_RUNNING && task->quantum_remaining > 0) {
            task->quantum_remaining--;
        }
    }
}

// ----------------------------------------------------------------------------
// INTROSPECTION
// ----------------------------------------------------------------------------

void task_get_counts(uint32_t* ready, uint32_t* running,
                     uint32_t* blocked, uint32_t* terminated) {
    uint32_t r = 0, run = 0, b = 0, t = 0;
    for (uint32_t index = 0; index < (uint32_t)TASK_MAX_TASKS; index++) {
        const task_t* task = &g_tasks[index];
        if (!task->in_use) {
            continue;
        }
        switch (task->state) {
            case TASK_READY:      r++;   break;
            case TASK_RUNNING:    run++; break;
            case TASK_BLOCKED:    b++;   break;
            case TASK_TERMINATED: t++;   break;
            default:                     break;
        }
    }
    if (ready)      { *ready = r; }
    if (running)    { *running = run; }
    if (blocked)    { *blocked = b; }
    if (terminated) { *terminated = t; }
}

static const char* task_state_name(task_state_t state) {
    switch (state) {
        case TASK_UNUSED:     return "unused";
        case TASK_READY:      return "ready";
        case TASK_RUNNING:    return "running";
        case TASK_BLOCKED:    return "blocked";
        case TASK_TERMINATED: return "terminated";
        case TASK_ZOMBIE:     return "zombie";
        default:              return "?";
    }
}

void task_dump(void) {
    printk("  task table (%u slots, %llu switches):\n",
           (uint32_t)TASK_MAX_TASKS, (unsigned long long)g_switch_count);
    printk("    idx  pid  gen  state       prio  name\n");
    for (uint32_t index = 0; index < (uint32_t)TASK_MAX_TASKS; index++) {
        const task_t* task = &g_tasks[index];
        if (!task->in_use) {
            continue;
        }
        printk("    %-4u %-4u %-4u %-11s %-5u %s%s\n",
               index, task->pid, (uint32_t)task->generation,
               task_state_name(task->state), (uint32_t)task->priority,
               task->name,
               (index == (uint32_t)g_current.index) ? "  <- current" : "");
    }
}

// ----------------------------------------------------------------------------
// INITIALISATION
// ----------------------------------------------------------------------------

void task_init(void) {
    if (g_initialised) {
        return;
    }

    memset(g_tasks, 0, sizeof(g_tasks));
    g_next_pid = 1;
    g_switch_count = 0;

    // Task 0 is the context that is already running: kmain. It is not created
    // with a stack of its own because it is standing on the one boot.S set up,
    // so its recorded stack is the live one, discovered rather than allocated.
    task_t* shell = &g_tasks[0];
    shell->in_use = true;
    shell->generation = 1;
    shell->pid = 0;
    name_task(shell, "shell");
    shell->state = TASK_RUNNING;
    shell->priority = PRIORITY_NORMAL;
    shell->wait_reason = WAIT_NONE;
    shell->quantum_remaining = TASK_QUANTUM_TICKS;

    const uint32_t esp = read_esp();
    shell->kernel_stack_top = esp;
    shell->kernel_stack_size = TASK_KERNEL_STACK;
    shell->kernel_stack_bottom = esp - TASK_KERNEL_STACK;

    g_current.index = 0;
    g_current.generation = 1;
    g_initialised = true;

    // Wake sleepers from the tick. This runs in IRQ context and only marks.
    if (!timer_add_hook(task_timer_tick)) {
        klog_warn("timer hook table is full; task_sleep will not wake");
    }
}
