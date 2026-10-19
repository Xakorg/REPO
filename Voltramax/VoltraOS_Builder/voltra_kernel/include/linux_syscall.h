#ifndef LINUX_SYSCALL_H
#define LINUX_SYSCALL_H

#include <stdint.h>
#include <stddef.h>
#include "isr.h"

/* Linux x86_64 Syscall Numbers */
#define SYS_read               0
#define SYS_write              1
#define SYS_open               2
#define SYS_close              3
#define SYS_stat               4
#define SYS_fstat              5
#define SYS_lstat              6
#define SYS_poll               7
#define SYS_lseek              8
#define SYS_mmap               9
#define SYS_mprotect          10
#define SYS_munmap            11
#define SYS_brk               12
#define SYS_rt_sigaction      13
#define SYS_rt_sigprocmask    14
#define SYS_rt_sigreturn      15
#define SYS_ioctl             16
#define SYS_pread64           17
#define SYS_pwrite64          18
#define SYS_readv             19
#define SYS_writev            20
#define SYS_access            21
#define SYS_pipe              22
#define SYS_select            23
#define SYS_sched_yield       24
#define SYS_mremap            25
#define SYS_msync             26
#define SYS_mincore           27
#define SYS_madvise           28
#define SYS_dup               32
#define SYS_dup2              33
#define SYS_pause             34
#define SYS_nanosleep         35
#define SYS_getitimer         36
#define SYS_alarm             37
#define SYS_setitimer         38
#define SYS_getpid            39
#define SYS_clone             56
#define SYS_fork              57
#define SYS_vfork             58
#define SYS_execve            59
#define SYS_exit              60
#define SYS_wait4             61
#define SYS_kill              62
#define SYS_uname             63
#define SYS_fcntl             72
#define SYS_fsync             74
#define SYS_fdatasync         75
#define SYS_truncate          76
#define SYS_ftruncate         77
#define SYS_getdents          78
#define SYS_getcwd            79
#define SYS_chdir             80
#define SYS_fchdir            81
#define SYS_rename            82
#define SYS_mkdir             83
#define SYS_rmdir             84
#define SYS_creat             85
#define SYS_link              86
#define SYS_unlink            87
#define SYS_symlink           88
#define SYS_readlink          89
#define SYS_chmod             90
#define SYS_fchmod            91
#define SYS_chown             92
#define SYS_fchown            93
#define SYS_lchown            94
#define SYS_umask             95
#define SYS_gettimeofday      96
#define SYS_getrlimit         97
#define SYS_getrusage         98
#define SYS_sysinfo           99
#define SYS_times            100
#define SYS_getuid           102
#define SYS_getgid           104
#define SYS_setuid           105
#define SYS_setgid           106
#define SYS_geteuid          107
#define SYS_getegid          108
#define SYS_setpgid          109
#define SYS_getppid          110
#define SYS_getpgrp          111
#define SYS_setsid           112
#define SYS_setreuid         113
#define SYS_setregid         114
#define SYS_getgroups        115
#define SYS_setgroups        116
#define SYS_setresuid        117
#define SYS_getresuid        118
#define SYS_setresgid        119
#define SYS_getresgid        120
#define SYS_getpgid          121
#define SYS_setfsuid         122
#define SYS_setfsgid         123
#define SYS_getsid           124
#define SYS_capget           125
#define SYS_capset           126
#define SYS_arch_prctl       158
#define SYS_gettid           186
#define SYS_futex            202
#define SYS_getdents64       217
#define SYS_set_tid_address  218
#define SYS_clock_gettime    228
#define SYS_clock_getres     229
#define SYS_clock_nanosleep  230
#define SYS_exit_group       231
#define SYS_openat           257
#define SYS_mkdirat          258
#define SYS_mknodat          259
#define SYS_fchownat         260
#define SYS_futimesat        261
#define SYS_newfstatat       262
#define SYS_unlinkat         263
#define SYS_renameat         264
#define SYS_linkat           265
#define SYS_symlinkat        266
#define SYS_readlinkat       267
#define SYS_fchmodat         268
#define SYS_faccessat        269
#define SYS_pipe2            293
#define SYS_prlimit64        302
#define SYS_getrandom        318
#define SYS_statx            332

/* Linux arch_prctl sub-functions */
#define ARCH_SET_GS 0x1001
#define ARCH_SET_FS 0x1002
#define ARCH_GET_FS 0x1003
#define ARCH_GET_GS 0x1004

/* Linux Error Codes (negative errno returned to application) */
#define LINUX_EPERM        1
#define LINUX_ENOENT       2
#define LINUX_ESRCH        3
#define LINUX_EINTR        4
#define LINUX_EIO          5
#define LINUX_ENXIO        6
#define LINUX_E2BIG        7
#define LINUX_ENOEXEC      8
#define LINUX_EBADF        9
#define LINUX_ECHILD      10
#define LINUX_EAGAIN      11
#define LINUX_ENOMEM      12
#define LINUX_EACCES      13
#define LINUX_EFAULT      14
#define LINUX_EBUSY       16
#define LINUX_EEXIST      17
#define LINUX_EXDEV       18
#define LINUX_ENODEV      19
#define LINUX_ENOTDIR     20
#define LINUX_EISDIR      21
#define LINUX_EINVAL      22
#define LINUX_ENFILE      23
#define LINUX_EMFILE      24
#define LINUX_ENOTTY      25
#define LINUX_ETXTBSY     26
#define LINUX_EFBIG       27
#define LINUX_ENOSPC      28
#define LINUX_ESPIPE      29
#define LINUX_EROFS       30
#define LINUX_EMLINK      31
#define LINUX_EPIPE       32
#define LINUX_EDOM        33
#define LINUX_ERANGE      34
#define LINUX_ENOSYS      38

/* Linux struct utsname */
struct linux_utsname {
    char sysname[65];
    char nodename[65];
    char release[65];
    char version[65];
    char machine[65];
    char domainname[65];
};

/* Linux struct stat (x86_64) */
struct linux_stat {
    uint64_t st_dev;
    uint64_t st_ino;
    uint64_t st_nlink;
    uint32_t st_mode;
    uint32_t st_uid;
    uint32_t st_gid;
    uint32_t __pad0;
    uint64_t st_rdev;
    int64_t  st_size;
    int64_t  st_blksize;
    int64_t  st_blocks;
    uint64_t st_atime;
    uint64_t st_atime_nsec;
    uint64_t st_mtime;
    uint64_t st_mtime_nsec;
    uint64_t st_ctime;
    uint64_t st_ctime_nsec;
    int64_t  __unused[3];
};

/* Linux timespec */
struct linux_timespec {
    int64_t tv_sec;
    int64_t tv_nsec;
};

/* Linux timeval */
struct linux_timeval {
    int64_t tv_sec;
    int64_t tv_usec;
};

/* Linux winsize for ioctl TIOCGWINSZ */
struct linux_winsize {
    uint16_t ws_row;
    uint16_t ws_col;
    uint16_t ws_xpixel;
    uint16_t ws_ypixel;
};

/* Linux mmap flags */
#define PROT_NONE       0x0
#define PROT_READ       0x1
#define PROT_WRITE      0x2
#define PROT_EXEC       0x4

#define MAP_SHARED      0x01
#define MAP_PRIVATE     0x02
#define MAP_FIXED       0x10
#define MAP_ANONYMOUS   0x20

/* Public API */
void init_linux_syscalls(void);
int64_t linux_syscall_dispatcher(uint64_t num, uint64_t a1, uint64_t a2, uint64_t a3, uint64_t a4, uint64_t a5, uint64_t a6, registers64_t *regs);

#endif /* LINUX_SYSCALL_H */
