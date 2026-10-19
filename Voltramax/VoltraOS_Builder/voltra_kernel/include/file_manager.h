/**
 * ============================================================================
 * VOLTRA OS KERNEL - FILE MANAGER SUBSYSTEM (file_manager_init)
 * ============================================================================
 *
 * The file manager is the layer between raw block devices and user space.
 * A user space app says "open /home/user/document.txt" and never learns which
 * physical device or file system actually holds those bytes.
 *
 * LAYER STACK (top to bottom):
 *   VFS API        -> path resolution, permissions, mount table
 *   File systems   -> fat32, ext4, tmpfs, iso9660, devfs
 *   Block layer    -> read/write blocks of 512 bytes to a device
 *   Drivers        -> AHCI, NVMe, IDE (ata)
 *
 * VoltraOS boots from NVMe in production hardware, so NVMe is the primary
 * block driver and AHCI/IDE exist for legacy and external drives.
 * ============================================================================
 */

#ifndef VOLTRA_FILE_MANAGER_H
#define VOLTRA_FILE_MANAGER_H

#include <stdint.h>
#include <stdbool.h>

// Block size for every filesystem VoltraOS supports
#define VOLTRA_BLOCK_SIZE       512
#define VOLTRA_NAME_MAX         255
#define VOLTRA_PATH_MAX         1024
#define VOLTRA_MAX_MOUNTS       16
#define VOLTRA_MAX_OPEN_FILES   256
#define VOLTRA_MAX_DIR_ENTRIES  4096

// File open flags (POSIX-compatible subset)
#define VOLTRA_O_RDONLY     0x0000
#define VOLTRA_O_WRONLY     0x0001
#define VOLTRA_O_RDWR       0x0002
#define VOLTRA_O_CREAT      0x0040
#define VOLTRA_O_EXCL       0x0080
#define VOLTRA_O_TRUNC      0x0200
#define VOLTRA_O_APPEND     0x0400
#define VOLTRA_O_DIRECTORY  0x10000

// File type bits (stored in inode.mode)
#define VOLTRA_S_IFMT       0xF000
#define VOLTRA_S_IFREG      0x8000
#define VOLTRA_S_IFDIR      0x4000
#define VOLTRA_S_IFCHR      0x2000
#define VOLTRA_S_IFBLK      0x6000
#define VOLTRA_S_IFIFO      0x1000
#define VOLTRA_S_IFLNK      0xA000

// Permission bits
#define VOLTRA_S_IRWXU       0700
#define VOLTRA_S_IRUSR       0400
#define VOLTRA_S_IWUSR       0200
#define VOLTRA_S_IRGRP       0040
#define VOLTRA_S_IWGRP       0020
#define VOLTRA_S_IROTH       0004
#define VOLTRA_S_IWOTH       0002

// Whence values for seek
#define VOLTRA_SEEK_SET  0
#define VOLTRA_SEEK_CUR  1
#define VOLTRA_SEEK_END  2

// Supported file systems
typedef enum {
    VOLTRA_FS_NONE = 0,
    VOLTRA_FS_FAT32,
    VOLTRA_FS_EXT4,
    VOLTRA_FS_TMPFS,
    VOLTRA_FS_ISO9660,
    VOLTRA_FS_DEVFS,
    VOLTRA_FS_PROCFS,
    VOLTRA_FS_NTFS3,
    VOLTRA_FS_MAX
} voltra_fs_type_t;

// Block device descriptor
typedef struct {
    char device_name[32];         // /dev/sda, /dev/nvme0
    char model[64];
    uint32_t sector_size;
    uint32_t total_sectors;
    uint32_t bytes_per_sector;
    bool read_only;
    bool is_removable;
    bool is_ssd;
    uint8_t bus_type;             // 0=IDE, 1=AHCI, 2=NVMe
    uint8_t device_id;
    uint8_t bar_index;
    uint32_t io_base;
} voltra_block_device_t;

// Inode (the Voltra inode, matching the existing VFS layer)
typedef struct {
    uint32_t inode_number;
    uint32_t parent_inode;
    uint16_t mode;
    uint16_t uid;
    uint16_t gid;
    uint32_t size;
    uint32_t blocks;
    uint64_t atime;
    uint64_t mtime;
    uint64_t ctime;
    uint8_t type;
    uint8_t cluster_count;
    uint32_t first_cluster;
    char name[VOLTRA_NAME_MAX + 1];
} voltra_inode_t;

// A directory entry as returned by readdir
typedef struct {
    char name[VOLTRA_NAME_MAX + 1];
    uint8_t type;
    uint32_t size;
    uint64_t modified;
    uint8_t permissions;
} voltra_dirent_t;

// An open file descriptor
typedef struct voltra_fd {
    int fd;
    bool in_use;
    voltra_inode_t* inode;
    uint32_t flags;
    uint32_t file_pos;
    uint32_t mount_index;
    uint32_t bytes_read;
    uint32_t bytes_written;
    struct voltra_fd* next;
} voltra_fd_t;

// A mount table entry
typedef struct {
    char mount_point[VOLTRA_PATH_MAX];
    char device[64];
    voltra_fs_type_t fs_type;
    bool mounted;
    bool read_only;
    uint32_t total_blocks;
    uint32_t free_blocks;
    uint32_t block_size;
    voltra_block_device_t* device_info;
} voltra_mount_t;

// The file manager root state
typedef struct {
    bool initialized;
    voltra_mount_t mounts[VOLTRA_MAX_MOUNTS];
    int mount_count;
    voltra_fd_t* open_files;
    int open_file_count;
    char cwd[VOLTRA_PATH_MAX];
    uint32_t dir_cache_size;
    uint64_t total_reads;
    uint64_t total_writes;
    uint32_t error_count;
} voltra_filemanager_t;

// ----------------------------------------------------------------------------
// Subsystem API
// ----------------------------------------------------------------------------

// Initialize the file manager and mount the root filesystem
int file_manager_init(void);

// Mount / unmount
int file_manager_mount(const char* source, const char* target, voltra_fs_type_t fs_type, bool read_only);
int file_manager_umount(const char* target);
int file_manager_mount_all(void);
void file_manager_dump_mounts(void);

// Path operations
int file_open(const char* path, uint32_t flags, uint32_t mode);
int file_close(int fd);
int file_read(int fd, void* buffer, uint32_t bytes);
int file_write(int fd, const void* buffer, uint32_t bytes);
int file_pread(int fd, void* buffer, uint32_t bytes, uint32_t offset);
int file_pwrite(int fd, const void* buffer, uint32_t bytes, uint32_t offset);
int file_seek(int fd, int32_t offset, int whence);
int file_truncate(int fd, uint32_t size);
int file_fsync(int fd);
int file_flush(int fd);

// Directory operations
int file_mkdir(const char* path, uint32_t mode);
int file_rmdir(const char* path);
int file_unlink(const char* path);
int file_rename(const char* old_path, const char* new_path);
int file_readdir(const char* path, voltra_dirent_t* entries, int max_entries);
int file_chdir(const char* path);
const char* file_getcwd(char* buffer, uint32_t size);

// Metadata
int file_stat(const char* path, voltra_inode_t* out);
int file_fstat(int fd, voltra_inode_t* out);
int file_chmod(const char* path, uint32_t mode);
int file_chown(const char* path, uint16_t uid, uint16_t gid);
int file_access(const char* path, int mode);

// Convenience whole-file helpers
int file_read_all(const char* path, void* buffer, uint32_t max_bytes);
int file_write_all(const char* path, const void* buffer, uint32_t bytes);
int file_exists(const char* path);
uint32_t file_size(const char* path);

// Block device management
int file_manager_add_block_device(const char* name, uint8_t bus_type, uint8_t device_id,
                                   uint32_t total_sectors, uint32_t sector_size, const char* model);
voltra_block_device_t* file_manager_get_block_device(const char* name);
int file_manager_probe_devices(void);

// Raw block I/O
int block_read(uint32_t device_id, uint64_t lba, uint32_t count, void* buffer);
int block_write(uint32_t device_id, uint64_t lba, uint32_t count, const void* buffer);
int block_flush(uint32_t device_id);

// Filesystem registration
int file_manager_register_fs(voltra_fs_type_t type, const char* name);
const char* file_manager_fs_name(voltra_fs_type_t type);

// tmpfs helpers (used for /tmp, /dev/shm, Xak AI scratch space)
int tmpfs_create(const char* name);
int tmpfs_destroy(const char* name);
uint32_t tmpfs_usage(const char* name);
uint32_t tmpfs_total(const char* name);

// devfs helpers (expose devices as files under /dev)
int devfs_register(const char* name, uint8_t major, uint8_t minor);
int devfs_unregister(const char* name);
int devfs_list(char* buffer, uint32_t size);

// procfs helpers (expose kernel state as files under /proc)
int procfs_create(const char* name, const char* content);
int procfs_update(const char* name, const char* content);
int procfs_read(const char* name, char* buffer, uint32_t size);

// Testing / diagnostics
int file_manager_self_test(void);
int file_manager_open_count(void);
int file_manager_mount_count(void);
uint32_t file_manager_free_blocks(const char* mount_point);
void file_manager_shutdown(void);

#endif // VOLTRA_FILE_MANAGER_H
