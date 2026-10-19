/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - MULTIBOOT INFORMATION STRUCTURE
 * ============================================================================
 *
 * VoltraPlay boots through GRUB in legacy BIOS mode (32-bit protected mode,
 * no long mode). GRUB passes us a multiboot information structure describing
 * what the firmware handed over: memory map, boot device, command line, and
 * framebuffer location if one was set.
 *
 * WHY NOT USE THE MODERN (MULTIBOOT2) HEADER
 * Multiboot2 is better specified and 64-bit native, but it requires GRUB2 and
 * a modern boot chain. The multiboot1 header works with every GRUB version
 * including legacy BIOS boots, which is exactly the hardware the first
 * VoltraPlay dev units use. Supporting both would double the parsing code for
 * no benefit at this stage.
 *
 * WHAT WE ACTUALLY USE OUT OF IT
 *   - the memory map, because the physical memory allocator cannot work
 *     without knowing which regions are RAM and which are firmware holes
 *   - the framebuffer, because the graphical shell renders into it
 *   - the command line, because it carries the boot verbosity and can force
 *     the kernel into safe mode if the previous boot panicked
 *   - the boot device, so the launcher can find the store partition
 *
 * Fields we do not use (VBE info, module list, framebuffer palette) are still
 * present in the struct so the layout matches the specification exactly. A
 * struct that only contained the fields we wanted would be a lie waiting to
 * bite whoever adds the next one.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_MULTIBOOT_H
#define VOLTRAPLAY_MULTIBOOT_H

#include "vtypes.h"

// ----------------------------------------------------------------------------
// MULTIBOOT CONSTANTS
// ----------------------------------------------------------------------------

// The magic number the bootloader writes in EAX to announce that EBX points at
// a multiboot1 information structure. This is the multiboot1 value; it is not
// the same as MULTIBOOT_HEADER_MAGIC below, which is what the kernel advertises
// to the loader. Getting these two confused is why a kernel can be recognised
// by GRUB and then reject the very structure GRUB handed it.
#define MULTIBOOT_BOOTLOADER_MAGIC  0x2BADB002u

// The magic we must place in the multiboot header itself so GRUB recognises
// the kernel as multiboot-compatible. The lower 16 bits are the architecture
// (0 is i386); the upper 16 must match.
#define MULTIBOOT_HEADER_MAGIC     0x1BADB002u

// Flags. These go in the header at offset 12 and tell GRUB which optional
// fields we provide.
//
//   0x00000001 request the memory map. Without it the PMM has to guess where
//                    usable RAM is, and guessing wrong means allocating over
//                    the kernel.
//   0x00000002 request the boot device.
//   0x00000004 request that GRUB use a graphics framebuffer instead of text
//                    mode. This is how we get a real resolution for the shell.
//   0x00010000 the alignment field (offset 24) must be honoured: our kernel
//                    is linked at 1MB and requires page alignment.
#define MULTIBOOT_HEADER_ALIGN     0x00000001u
#define MULTIBOOT_HEADER_MEMINFO   0x00000002u
#define MULTIBOOT_HEADER_BOOTDEV  0x00000004u

#define MULTIBOOT_INFO_MEMORY      0x00000001u
#define MULTIBOOT_INFO_BOOTDEV     0x00000002u
#define MULTIBOOT_INFO_CMDLINE     0x00000004u
#define MULTIBOOT_INFO_MODS        0x00000008u
#define MULTIBOOT_INFO_FRAMEBUFFER 0x00010000u

// ----------------------------------------------------------------------------
// MULTIBOOT HEADER
//
// Placed in the first 8KB of the file, page aligned, within the first 32768
// bytes. GRUB scans for the magic before it loads the image, so this struct
// must not be optimised away or moved by the linker. It is marked section
// ".multiboot" for exactly that reason.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t magic;
    uint32_t flags;
    uint32_t checksum;        // magic + flags + checksum must be 0
} multiboot_header_t;

// ----------------------------------------------------------------------------
// INFORMATION STRUCTURE
//
// Passed to us in EBX with the magic in EAX.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t flags;
    uint32_t mem_lower;           // kilobytes of RAM below 1MB
    uint32_t mem_upper;           // kilobytes of RAM above 1MB
    uint32_t boot_device;         // BIOS device the kernel was loaded from
    uint32_t cmdline;             // physical address of a NUL-terminated string
    uint32_t mods_count;
    uint32_t mods_addr;           // physical address of the module array
    uint32_t syms[4];             // optional symbol table info
    uint32_t mmap_length;         // bytes of memory map
    uint32_t mmap_addr;           // physical address of the memory map
    uint32_t drives_length;
    uint32_t drives_addr;
    uint32_t config_table;
    uint32_t boot_loader_name;    // physical address of the loader name
    uint32_t apm_table;
} multiboot_info_t;

// ----------------------------------------------------------------------------
// MEMORY MAP ENTRIES
//
// The map is an array of these with a variable-sized tail: each entry is a
// 4-byte size field followed by that many bytes of address data. We only ask
// for the base address and length, so we read size, skip it, and take the
// first two words. Getting this wrong is a classic off-by-a-few-bytes bug
// that reads the next entry's size as an address.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t size;                // size of this entry, NOT including this field
    uint32_t base_addr;           // start of the region
    uint32_t length;              // length in bytes
    uint32_t type;
} multiboot_mmap_entry_t;

// Region types. We only allocate from type 1. Everything else is firmware,
// MMIO, or a hole we must not touch.
#define MULTIBOOT_MEMORY_AVAILABLE          1
#define MULTIBOOT_MEMORY_RESERVED           2
#define MULTIBOOT_MEMORY_ACPI_RECLAIMABLE   3
#define MULTIBOOT_MEMORY_NVS                4
#define MULTIBOOT_MEMORY_BADRAM             5

// ----------------------------------------------------------------------------
// FRAMEBUFFER
//
// Present when the kernel header asked for graphics mode (MULTIBOOT_HEADER_*
// bit 2) and GRUB honoured it. If this is absent the kernel falls back to the
// VGA text console, which is a supported mode, not an error.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t type;                // 0 = indexed, 1 = direct RGB
    uint32_t phys_addr;
    uint32_t pitch;               // bytes per scanline
    uint32_t width;               // pixels
    uint32_t height;              // scanlines
    uint8_t  bpp;                 // bits per pixel
    uint8_t  red_field_position;
    uint8_t  red_mask_size;
    uint8_t  green_field_position;
    uint8_t  green_mask_size;
    uint8_t  blue_field_position;
    uint8_t  blue_mask_size;
} multiboot_framebuffer_t;

// ----------------------------------------------------------------------------
// MODULES
//
// We only ever load one: the second stage. GRUB can embed it in the image, and
// the multiboot header does not flag us for it, so in practice mods_count is
// zero. The parser is here anyway because a future "recovery" boot mode will
// need it and it is ten lines.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t mod_start;
    uint32_t mod_end;
    uint32_t string;
    uint32_t reserved;
} multiboot_module_t;

typedef struct {
    uint32_t mod_count;
    multiboot_module_t mods[16];
} multiboot_mod_list_t;

// ----------------------------------------------------------------------------
// HELPER ACCESSORS
//
// Reading multiboot_info_t fields needs the boot loader name, the module
// list, and the framebuffer, which are behind pointer-to-pointer indirections
// in the spec. These do that once, with the pointer dance in a single place,
// so no caller has to remember it.
// ----------------------------------------------------------------------------

const char* multiboot_boot_loader_name(void);
const char* multiboot_cmdline(void);
const multiboot_framebuffer_t* multiboot_framebuffer(void);

// Number of entries in the memory map. Computed once and cached, because
// walking the variable-length entries to count them is otherwise done by
// everyone who needs the map.
uint32_t multiboot_mmap_entry_count(void);

// Return entry 'index' from the memory map, or NULL if out of range. Fills the
// four fields the kernel actually uses and zeroes the rest.
const multiboot_mmap_entry_t* multiboot_mmap_entry(uint32_t index);

// Bind the multiboot info once at boot so the accessors above work. Returns
// false if the magic is wrong, which means we were not booted the way we
// think we were and continuing would be guessing.
bool multiboot_parse(uint32_t magic, uint32_t address);

// ----------------------------------------------------------------------------
// MEMORY SUMMARY
//
// What the memory map says, in kilobytes, without touching the PMM's own
// structures. Used by the boot banner, by the memory-test boot menu entry, and
// by the PMM to size itself before it has allocated anything.
//
// This lives in the header rather than in multiboot.c because the PMM needs it,
// and a type that only its implementation can see is a type nobody else can
// allocate.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t total_kb;          // all regions marked available, in kilobytes
    uint32_t available_kb;
    uint32_t reserved_kb;
    uint32_t reclaimable_kb;
    uint32_t region_count;
    uint32_t largest_free_base;
    uint32_t largest_free_size;
} multiboot_memory_summary_t;

// Fill in the summary. Safe before pmm_init, since it reads only the boot
// information GRUB left in memory.
void multiboot_memory_summary(multiboot_memory_summary_t* out);

// ----------------------------------------------------------------------------
// ACCESS TO THE BOOT INFORMATION BLOCK ITSELF
//
// The PMM has to reserve the memory map, the command line, the module list and
// the boot loader name: all of them are separate blocks of memory that GRUB
// allocated above 1MB, and not one of them is described by the memory map. A PMM
// that hands any of them to a cartridge will find its own inputs rewritten.
//
// The block has no length field of its own, so multiboot_info_span returns the
// size of the fixed structure and the PMM rounds up to pages. That is the
// correct granularity anyway: a reservation is page-granular, so reserving a few
// bytes more than the structure costs nothing.
// ----------------------------------------------------------------------------

const multiboot_info_t* multiboot_info(void);

// Physical address of the memory map, and its length in bytes. Reserved
// separately from the info block because on some loaders it sits well away from
// it, past the end of the fixed structure.
uint32_t multiboot_mmap_address(void);
uint32_t multiboot_mmap_length(void);

#endif /* VOLTRAPLAY_MULTIBOOT_H */