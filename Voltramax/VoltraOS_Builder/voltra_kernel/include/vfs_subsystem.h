/**
 * ============================================================================
 * VOLTRA OS KERNEL - VFS SUBSYSTEM MOUNT MANAGER
 * ============================================================================
 *
 * vfs.h defines the VFS abstraction (superblock, inode, dentry, file).
 * This file is the SUBSYSTEM MANAGER: it owns the mount table, brings up
 * the virtual filesystems the user sees on a running system, and keeps
 * path resolution in sync with file_manager.c's block layer.
 *
 * THE FILESYSTEMS VoltraOS MOUNTS AT BOOT
 *   /        fat32   or  ext4   on the NVMe SSD (the real root)
 *   /boot    fat32            the EFI/GRUB partition
 *   /home    ext4             user data, encrypted with AES-256 when enabled
 *   /tmp     tmpfs            RAM backed, wiped on reboot
 *   /dev     devfs            generated from the device manager's device tree
 *   /proc    procfs           generated from live kernel state
 *   /sys     sysfs            driver and hardware attribute trees
 *   /run     tmpfs            runtime state (pids, sockets, locks)
 *   /voltra  ext4             the sealed system partition (read-only)
 *
 * /voltra is what makes the OS tamper-resistant: it holds the kernel, the
 * shell, and every system binary, and it is mounted read-only with a verified
 * hash chain. Even root cannot write to it at runtime.
 * ============================================================================
 */

#ifndef VOLTRA_VFS_SUBSYSTEM_H
#define VOLTRA_VFS_SUBSYSTEM_H

#include <stdint.h>
#include <stdbool.h>
#include "vfs.h"
#include "file_manager.h"

// Flags controlling how a filesystem is mounted
#define VOLTRA_MNT_RDONLY      0x0001
#define VOLTRA_MNT_NOSUID      0x0002
#define VOLTRA_MNT_NODEV       0x0004
#define VOLTRA_MNT_NOEXEC      0x0008
#define VOLTRA_MNT_SYNC        0x0010
#define VOLTRA_MNT_RELATIME    0x0020
#define VOLTRA_MNT_STRICTATIME 0x0040
#define VOLTRA_MNT_ATIME       0x0080
#define VOLTRA_MNT_NORELATIME  0x0100

// Well-known mount points
#define VOLTRA_ROOT        "/"
#define VOLTRA_BOOT        "/boot"
#define VOLTRA_HOME        "/home"
#define VOLTRA_TMP         "/tmp"
#define VOLTRA_DEV         "/dev"
#define VOLTRA_PROC        "/proc"
#define VOLTRA_SYS         "/sys"
#define VOLTRA_RUN         "/run"
#define VOLTRA_VOLTRA      "/voltra"
#define VOLTRA_MNT         "/mnt"
#define VOLTRA_MEDIA       "/media"

// A live mount table entry
typedef struct {
    char target[VOLTRA_PATH_MAX];
    char source[64];
    char device_name[32];
    voltra_fs_type_t fs_type;
    char fs_label[32];
    uint32_t options;
    bool mounted;
    bool read_only;
    bool sealed;                 // /voltra and /boot are sealed
    uint64_t mount_time_ms;
    uint32_t total_bytes;
    uint32_t free_bytes;
    superblock_t* sb;
} voltra_vfsmount_t;

// The VFS subsystem root
typedef struct {
    bool initialized;
    voltra_vfsmount_t mounts[VOLTRA_MAX_MOUNTS];
    int mount_count;

    // The sealed system partition's integrity chain
    bool seal_chain_valid;
    uint8_t seal_hash[32];
    uint32_t seal_generation;
    bool secure_boot_enforced;

    // The current root
    superblock_t* root_sb;
    char root_device[32];

    // Statistics
    uint64_t mounts_total;
    uint64_t unmounts_total;
    uint64_t path_resolutions;
    uint32_t errors;
} voltra_vfs_subsystem_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

// Bring up the whole VFS layer and mount every standard filesystem
int vfs_subsystem_init(void);
void vfs_subsystem_shutdown(void);

// Mount / unmount
int vfs_subsystem_mount(const char* source, const char* target, voltra_fs_type_t fs_type, uint32_t options);
int vfs_subsystem_umount(const char* target);
int vfs_subsystem_remount(const char* target, uint32_t options);
bool vfs_is_mounted(const char* target);
voltra_vfsmount_t* vfs_get_mount(const char* target);
int vfs_mount_count(void);
void vfs_dump_mounts(void);

// Standard mount points
int vfs_mount_pseudo_filesystems(void);
int vfs_mount_root(const char* device, voltra_fs_type_t fs_type);
int vfs_mount_tmpfs(void);
int vfs_mount_devfs(void);
int vfs_mount_procfs(void);
int vfs_mount_sysfs(void);
int vfs_mount_home(void);
int vfs_mount_voltra(void);       // the sealed system partition

// Sealing and integrity (anti-tamper for the system partition)
int vfs_seal_partition(const char* target, const uint8_t* hash);
int vfs_verify_seal(const char* target);
bool vfs_seal_is_valid(const char* target);
int vfs_set_secure_boot(bool enforced);
bool vfs_secure_boot_enforced(void);
int vfs_seal_generation(void);

// Space accounting
int vfs_statfs(const char* target, uint32_t* total_bytes, uint32_t* free_bytes, uint32_t* total_files);
uint32_t vfs_free_space(const char* target);
uint32_t vfs_total_space(const char* target);

// Path resolution
file_t* vfs_resolve(const char* path, uint32_t flags);
int vfs_stat(const char* path, inode_t* out);
int vfs_exists(const char* path);
int vfs_is_directory(const char* path);
int vfs_is_regular_file(const char* path);
uint64_t vfs_file_size(const char* path);

// Virtual filesystem contents
// /proc
int vfs_proc_create(const char* name, const char* content);
int vfs_proc_update(const char* name, const char* content);
int vfs_proc_read(const char* name, char* buffer, uint32_t size);
int vfs_proc_remove(const char* name);
// /sys
int vfs_sys_create_attr(const char* path, uint32_t value);
int vfs_sys_read_attr(const char* path, uint32_t* value);
int vfs_sys_set_string_attr(const char* path, const char* value);
int vfs_sys_get_string_attr(const char* path, char* buffer, uint32_t size);
// /dev
int vfs_dev_register(const char* name, uint8_t major, uint8_t minor);
int vfs_dev_unregister(const char* name);
int vfs_dev_list(char* buffer, uint32_t size);

// Diagnostics
int vfs_subsystem_self_test(void);
void vfs_dump_stats(void);
uint64_t vfs_path_resolutions(void);
void vfs_print_tree(const char* path, int depth);

#endif // VOLTRA_VFS_SUBSYSTEM_H
