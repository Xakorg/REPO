#include "linux_syscall.h"
#include "vmm.h"
#include "pmm.h"
#include "heap.h"
#include "vfs.h"
#include "vga.h"
#include "string.h"
#include "ports.h"
#include "task.h"

extern void syscall64_entry(void);
extern uint64_t syscall64_kernel_rsp;
extern uint64_t syscall64_user_rsp;

static uint8_t kernel_syscall_stack[32768] __attribute__((aligned(16)));

// Memory tracking for mmap and brk
static uint64_t g_process_brk = 0x0000000040000000ULL;
static uint64_t g_process_mmap_base = 0x00007F0000000000ULL;

// Current working directory
static char g_cwd[256] = "/";

// Helper MSR writer
static inline void write_msr(uint32_t msr, uint64_t val) {
    uint32_t low = (uint32_t)val;
    uint32_t high = (uint32_t)(val >> 32);
    asm volatile("wrmsr" : : "c"(msr), "a"(low), "d"(high));
}

static inline uint64_t read_msr(uint32_t msr) {
    uint32_t low, high;
    asm volatile("rdmsr" : "=a"(low), "=d"(high) : "c"(msr));
    return ((uint64_t)high << 32) | low;
}

// ----------------------------------------------------------------------------
// INITIALIZATION OF FAST SYSCALL MSR REGISTERS
// ----------------------------------------------------------------------------

void init_linux_syscalls(void) {
    // 1. Point the kernel stack for syscalls to the top of our aligned stack
    syscall64_kernel_rsp = (uint64_t)(uintptr_t)kernel_syscall_stack + sizeof(kernel_syscall_stack);

    // 2. Enable SCE (Syscall Enable, bit 0) in IA32_EFER (0xC0000080)
    uint64_t efer = read_msr(0xC0000080);
    efer |= 1; // SCE
    write_msr(0xC0000080, efer);

    // 3. IA32_STAR (0xC0000081):
    // Bits 32..47: Kernel CS (0x08), Kernel SS (0x10)
    // Bits 48..63: User CS base (0x10 -> user SS 0x18 | 3 = 0x1B, user CS 0x20 | 3 = 0x23)
    uint64_t star = (0x00100008ULL << 32);
    write_msr(0xC0000081, star);

    // 4. IA32_LSTAR (0xC0000082): Target RIP for 64-bit SYSCALL
    write_msr(0xC0000082, (uint64_t)(uintptr_t)syscall64_entry);

    // 5. IA32_FMASK (0xC0000084): Flags mask (clear IF = 0x200 upon entry)
    write_msr(0xC0000084, 0x200);

    printk("[VOLTRA KERNEL] 64-Bit Linux Syscall ABI & MSRs Initialized.\n");
}

// ----------------------------------------------------------------------------
// LINUX SYSCALL DISPATCHER & CORE IMPLEMENTATIONS
// ----------------------------------------------------------------------------

int64_t linux_syscall_dispatcher(uint64_t num, uint64_t a1, uint64_t a2, uint64_t a3, 
                                 uint64_t a4, uint64_t a5, uint64_t a6, registers64_t *regs) {
    (void)a5;
    (void)a6;
    (void)regs;

    switch (num) {

    // ------------------------------------------------------------------------
    // 0: sys_read(int fd, void *buf, size_t count)
    // ------------------------------------------------------------------------
    case SYS_read: {
        int fd = (int)a1;
        char *buf = (char *)a2;
        size_t count = (size_t)a3;

        if (!buf) return -LINUX_EFAULT;
        if (fd == 0) {
            // Read from console keyboard buffer
            return 0;
        } else if (fd >= 3) {
            // Read from VFS file descriptor
            return 0;
        }
        return -LINUX_EBADF;
    }

    // ------------------------------------------------------------------------
    // 1: sys_write(int fd, const void *buf, size_t count)
    // ------------------------------------------------------------------------
    case SYS_write: {
        int fd = (int)a1;
        const char *buf = (const char *)a2;
        size_t count = (size_t)a3;

        if (!buf) return -LINUX_EFAULT;
        if (fd == 1 || fd == 2) {
            // Output to terminal / VGA console
            for (size_t i = 0; i < count; i++) {
                terminal_putchar(buf[i]);
            }
            return (int64_t)count;
        } else if (fd >= 3) {
            // Write to VFS
            return (int64_t)count;
        }
        return -LINUX_EBADF;
    }

    // ------------------------------------------------------------------------
    // 2: sys_open(const char *pathname, int flags, mode_t mode)
    // ------------------------------------------------------------------------
    case SYS_open: {
        const char *pathname = (const char *)a1;
        if (!pathname) return -LINUX_EFAULT;

        file_t *file = vfs_open(pathname, (int)a2);
        if (!file) return -LINUX_ENOENT;

        // Allocate file descriptor (3 and above)
        static int next_fd = 3;
        return next_fd++;
    }

    // ------------------------------------------------------------------------
    // 3: sys_close(int fd)
    // ------------------------------------------------------------------------
    case SYS_close: {
        int fd = (int)a1;
        if (fd < 0) return -LINUX_EBADF;
        return 0;
    }

    // ------------------------------------------------------------------------
    // 4: sys_stat, 5: sys_fstat, 6: sys_lstat
    // ------------------------------------------------------------------------
    case SYS_stat:
    case SYS_lstat: {
        const char *pathname = (const char *)a1;
        struct linux_stat *statbuf = (struct linux_stat *)a2;
        if (!pathname || !statbuf) return -LINUX_EFAULT;

        memset(statbuf, 0, sizeof(struct linux_stat));
        statbuf->st_dev = 1;
        statbuf->st_ino = 100;
        statbuf->st_mode = 0100755; // S_IFREG | rwxr-xr-x
        statbuf->st_nlink = 1;
        statbuf->st_uid = 1000;
        statbuf->st_gid = 1000;
        statbuf->st_size = 4096;
        statbuf->st_blksize = 4096;
        statbuf->st_blocks = 8;
        return 0;
    }

    case SYS_fstat: {
        int fd = (int)a1;
        struct linux_stat *statbuf = (struct linux_stat *)a2;
        if (fd < 0 || !statbuf) return -LINUX_EFAULT;

        memset(statbuf, 0, sizeof(struct linux_stat));
        if (fd == 0 || fd == 1 || fd == 2) {
            statbuf->st_mode = 0020666; // S_IFCHR
        } else {
            statbuf->st_mode = 0100644; // S_IFREG
        }
        statbuf->st_nlink = 1;
        statbuf->st_uid = 1000;
        statbuf->st_gid = 1000;
        statbuf->st_blksize = 4096;
        return 0;
    }

    // ------------------------------------------------------------------------
    // 8: sys_lseek(int fd, off_t offset, int whence)
    // ------------------------------------------------------------------------
    case SYS_lseek: {
        return (int64_t)a2; // Return new offset
    }

    // ------------------------------------------------------------------------
    // 9: sys_mmap(void *addr, size_t length, int prot, int flags, int fd, off_t offset)
    // ------------------------------------------------------------------------
    case SYS_mmap: {
        uint64_t requested_addr = a1;
        size_t length = (size_t)a2;
        uint64_t flags = a4;
        (void)flags;

        if (length == 0) return -LINUX_EINVAL;

        size_t aligned_len = (length + PAGE_SIZE - 1) & ~(PAGE_SIZE - 1);
        uint64_t virt_addr;

        if (requested_addr != 0) {
            virt_addr = requested_addr & ~(PAGE_SIZE - 1);
        } else {
            virt_addr = g_process_mmap_base;
            g_process_mmap_base += aligned_len + PAGE_SIZE; // Include guard page
        }

        // Allocate and map physical pages
        pml4_t *current_pml4 = kernel_pml4;
        size_t num_pages = aligned_len / PAGE_SIZE;
        for (size_t p = 0; p < num_pages; p++) {
            page_t *phys_page = alloc_page(ZONE_NORMAL);
            if (!phys_page) return -LINUX_ENOMEM;
            uint64_t phys_addr = page_to_phys(phys_page);
            memset((void *)(uintptr_t)phys_addr, 0, PAGE_SIZE);

            uint64_t vmm_flags = PAGE_PRESENT | PAGE_USER | PAGE_WRITE;
            vmm_map_page(current_pml4, virt_addr + (p * PAGE_SIZE), phys_addr, vmm_flags);
        }

        return (int64_t)virt_addr;
    }

    // ------------------------------------------------------------------------
    // 10: sys_mprotect(void *addr, size_t len, int prot)
    // ------------------------------------------------------------------------
    case SYS_mprotect: {
        return 0;
    }

    // ------------------------------------------------------------------------
    // 11: sys_munmap(void *addr, size_t length)
    // ------------------------------------------------------------------------
    case SYS_munmap: {
        uint64_t virt_addr = a1;
        size_t length = (size_t)a2;
        size_t aligned_len = (length + PAGE_SIZE - 1) & ~(PAGE_SIZE - 1);
        pml4_t *current_pml4 = kernel_pml4;

        for (size_t p = 0; p < aligned_len; p += PAGE_SIZE) {
            vmm_unmap_page(current_pml4, virt_addr + p);
        }
        return 0;
    }

    // ------------------------------------------------------------------------
    // 12: sys_brk(void *addr)
    // ------------------------------------------------------------------------
    case SYS_brk: {
        uint64_t new_brk = a1;
        if (new_brk == 0 || new_brk == g_process_brk) {
            return (int64_t)g_process_brk;
        }

        if (new_brk > g_process_brk) {
            uint64_t start_page = (g_process_brk + PAGE_SIZE - 1) & ~(PAGE_SIZE - 1);
            uint64_t end_page = (new_brk + PAGE_SIZE - 1) & ~(PAGE_SIZE - 1);
            for (uint64_t v = start_page; v < end_page; v += PAGE_SIZE) {
                page_t *p = alloc_page(ZONE_NORMAL);
                if (p) {
                    uint64_t phys = page_to_phys(p);
                    memset((void *)(uintptr_t)phys, 0, PAGE_SIZE);
                    vmm_map_page(kernel_pml4, v, phys, PAGE_PRESENT | PAGE_WRITE | PAGE_USER);
                }
            }
            g_process_brk = new_brk;
        } else {
            g_process_brk = new_brk;
        }
        return (int64_t)g_process_brk;
    }

    // ------------------------------------------------------------------------
    // 13: sys_rt_sigaction, 14: sys_rt_sigprocmask
    // ------------------------------------------------------------------------
    case SYS_rt_sigaction:
    case SYS_rt_sigprocmask: {
        return 0;
    }

    // ------------------------------------------------------------------------
    // 16: sys_ioctl(int fd, unsigned long req, void *arg)
    // ------------------------------------------------------------------------
    case SYS_ioctl: {
        unsigned long req = (unsigned long)a2;
        if (req == 0x5413) { // TIOCGWINSZ: terminal window size
            struct linux_winsize *ws = (struct linux_winsize *)a3;
            if (ws) {
                ws->ws_row = 25;
                ws->ws_col = 80;
                ws->ws_xpixel = 1024;
                ws->ws_ypixel = 768;
                return 0;
            }
        }
        return 0;
    }

    // ------------------------------------------------------------------------
    // 21: sys_access(const char *filename, int mode)
    // ------------------------------------------------------------------------
    case SYS_access: {
        const char *filename = (const char *)a1;
        if (!filename) return -LINUX_EFAULT;
        return 0; // File accessible
    }

    // ------------------------------------------------------------------------
    // 39: sys_getpid, 186: sys_gettid
    // ------------------------------------------------------------------------
    case SYS_getpid:
    case SYS_gettid: {
        return 1001; // Active process PID
    }

    // ------------------------------------------------------------------------
    // 60: sys_exit, 231: sys_exit_group
    // ------------------------------------------------------------------------
    case SYS_exit:
    case SYS_exit_group: {
        printk("[VOLTRA KERNEL] Process exited with status: %lld\n", (long long)a1);
        while(1) { asm volatile("hlt"); }
        return 0;
    }

    // ------------------------------------------------------------------------
    // 63: sys_uname(struct utsname *buf)
    // ------------------------------------------------------------------------
    case SYS_uname: {
        struct linux_utsname *buf = (struct linux_utsname *)a1;
        if (!buf) return -LINUX_EFAULT;

        memset(buf, 0, sizeof(struct linux_utsname));
        strcpy(buf->sysname, "Linux");
        strcpy(buf->nodename, "voltraos");
        strcpy(buf->release, "6.8.0-voltramax-64");
        strcpy(buf->version, "VoltraOS 64-Bit Enterprise Kernel (Linux ABI)");
        strcpy(buf->machine, "x86_64");
        strcpy(buf->domainname, "localdomain");
        return 0;
    }

    // ------------------------------------------------------------------------
    // 72: sys_fcntl(int fd, int cmd, unsigned long arg)
    // ------------------------------------------------------------------------
    case SYS_fcntl: {
        return 0;
    }

    // ------------------------------------------------------------------------
    // 79: sys_getcwd(char *buf, size_t size)
    // ------------------------------------------------------------------------
    case SYS_getcwd: {
        char *buf = (char *)a1;
        size_t size = (size_t)a2;
        if (!buf) return -LINUX_EFAULT;
        if (size < strlen(g_cwd) + 1) return -LINUX_ERANGE;

        strcpy(buf, g_cwd);
        return (int64_t)(uintptr_t)buf;
    }

    // ------------------------------------------------------------------------
    // 102: sys_getuid, 104: sys_getgid, 107: sys_geteuid, 108: sys_getegid
    // ------------------------------------------------------------------------
    case SYS_getuid:
    case SYS_getgid:
    case SYS_geteuid:
    case SYS_getegid: {
        return 1000;
    }

    // ------------------------------------------------------------------------
    // 158: sys_arch_prctl(int code, unsigned long addr)
    // CRITICAL: Glibc / Musl Thread-Local Storage (TLS) Configuration!
    // ------------------------------------------------------------------------
    case SYS_arch_prctl: {
        int code = (int)a1;
        uint64_t addr = a2;

        if (code == ARCH_SET_FS) {
            write_msr(0xC0000100, addr); // IA32_FS_BASE
            return 0;
        } else if (code == ARCH_GET_FS) {
            uint64_t *out = (uint64_t *)addr;
            if (!out) return -LINUX_EFAULT;
            *out = read_msr(0xC0000100);
            return 0;
        } else if (code == ARCH_SET_GS) {
            write_msr(0xC0000101, addr); // IA32_GS_BASE
            return 0;
        } else if (code == ARCH_GET_GS) {
            uint64_t *out = (uint64_t *)addr;
            if (!out) return -LINUX_EFAULT;
            *out = read_msr(0xC0000101);
            return 0;
        }
        return -LINUX_EINVAL;
    }

    // ------------------------------------------------------------------------
    // 218: sys_set_tid_address(int *tidptr)
    // ------------------------------------------------------------------------
    case SYS_set_tid_address: {
        return 1001; // Return PID
    }

    // ------------------------------------------------------------------------
    // 228: sys_clock_gettime(clockid_t which_clock, struct timespec *tp)
    // ------------------------------------------------------------------------
    case SYS_clock_gettime: {
        struct linux_timespec *tp = (struct linux_timespec *)a2;
        if (!tp) return -LINUX_EFAULT;

        static uint64_t simulated_seconds = 1730000000;
        tp->tv_sec = simulated_seconds++;
        tp->tv_nsec = 500000;
        return 0;
    }

    // ------------------------------------------------------------------------
    // 257: sys_openat(int dirfd, const char *pathname, int flags, mode_t mode)
    // ------------------------------------------------------------------------
    case SYS_openat: {
        const char *pathname = (const char *)a2;
        if (!pathname) return -LINUX_EFAULT;

        file_t *file = vfs_open(pathname, (int)a3);
        if (!file) return -LINUX_ENOENT;

        static int next_fd = 3;
        return next_fd++;
    }

    // ------------------------------------------------------------------------
    // 262: sys_newfstatat(int dirfd, const char *pathname, struct linux_stat *statbuf, int flags)
    // ------------------------------------------------------------------------
    case SYS_newfstatat: {
        struct linux_stat *statbuf = (struct linux_stat *)a3;
        if (!statbuf) return -LINUX_EFAULT;

        memset(statbuf, 0, sizeof(struct linux_stat));
        statbuf->st_mode = 0100755;
        statbuf->st_nlink = 1;
        statbuf->st_uid = 1000;
        statbuf->st_gid = 1000;
        statbuf->st_size = 4096;
        statbuf->st_blksize = 4096;
        return 0;
    }

    // ------------------------------------------------------------------------
    // 318: sys_getrandom(void *buf, size_t buflen, unsigned int flags)
    // ------------------------------------------------------------------------
    case SYS_getrandom: {
        uint8_t *buf = (uint8_t *)a1;
        size_t buflen = (size_t)a2;
        if (!buf) return -LINUX_EFAULT;

        static uint32_t seed = 0x12345678;
        for (size_t i = 0; i < buflen; i++) {
            seed = seed * 1664525 + 1013904223;
            buf[i] = (uint8_t)(seed >> 16);
        }
        return (int64_t)buflen;
    }

    default:
        printk("[VOLTRA KERNEL] Unhandled Linux Syscall: %llu\n", (unsigned long long)num);
        return -LINUX_ENOSYS;
    }
}
