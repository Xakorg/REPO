/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - PHYSICAL MEMORY MANAGER
 * ============================================================================
 *
 * The PMM owns one question: which 4KB pages of physical RAM are free, and
 * which belong to something else. Every other subsystem that wants memory
 * asks here and nowhere else.
 *
 * WHY A BITMAP
 *
 * A bitmap costs one bit per page. On a 4GB machine that is 128KB: 32 pages.
 * The alternatives are worse in ways that matter on a handheld:
 *
 *   A free list costs 4 bytes per free page, so it is 16 times the memory of
 *   the bitmap it replaces, and it fragments. Worse, it cannot answer "is this
 *   address free?" in constant time, and the page fault handler needs to answer
 *   exactly that before it can decide whether to allocate or to kill the
 *   process.
 *
 *   A buddy system answers allocation fast but cannot answer "is this specific
 *   page reserved?" without searching, and its worst-case fragmentation on a
 *   handheld's 2GB of RAM is a real problem, not a theoretical one.
 *
 *   Implicit free-page detection by writing a pattern over all memory is what
 *   firmware does. It destroys the framebuffer and takes a second, and it
 *   cannot distinguish firmware regions from holes.
 *
 * The bitmap wins for a console for one reason above all: the page fault
 * handler runs on a fault path where a search is unacceptable, and a bitmap
 * lookup is a shift and a mask.
 *
 * WHERE THE BITMAP LIVES
 *
 * In the first available pages above the kernel's own image, marked used before
 * anything else can allocate them. This is done in two passes rather than one
 * because the bitmap cannot be sized until the memory map has been walked, and
 * the memory map cannot be walked without somewhere to put the result. The
 * first pass counts available pages and computes the bitmap size; the second
 * pass places the bitmap and then marks everything.
 *
 * HOW MUCH IS GIVEN UP
 *
 * For 4GB of RAM the bitmap is 128KB. On a handheld with 2GB or 4GB that is
 * between 0.003% and 0.006% of memory, which is not a number worth optimising.
 * It is worth stating, because "bitmap allocator wastes memory" is a common
 * objection and the arithmetic here is the answer to it.
 *
 * THE RESERVED SET
 *
 * Not everything marked available by the bootloader is safe to use:
 *
 *   0x00000000 - 0x00000FFF   the real-mode IVT, still mapped by the CPU
 *   0x00000500 - 0x000005FF   the BIOS data area, actively used by services
 *   0x00006000 - 0x00006FFF   the EBDA, whose real size is only in the BDA
 *   0x00007C00 - 0x00007FFF   the boot sector we were loaded from
 *   0x000A0000 - 0x000FFFFF   VGA and BIOS ROM windows, and all of MMIO
 *   the kernel image           wherever the linker script put it
 *   the bitmap itself          the first pages above the kernel
 *   the multiboot info         placed by GRUB, address only known at runtime
 *   the framebuffer            ditto, and it is megabytes
 *
 * The last two are the reason the memory map alone is not enough. GRUB places
 * both above 1MB in whatever free space it found, and nothing in the map marks
 * them, so a PMM that trusted the map would eventually hand the framebuffer to
 * a cartridge as a page of writable RAM. The screen would fill with game
 * graphics every time the allocator reached it.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_PMM_H
#define VOLTRAPLAY_PMM_H

#include "vtypes.h"
#include "multiboot.h"

// ----------------------------------------------------------------------------
// PAGE GEOMETRY
// ----------------------------------------------------------------------------

// Page geometry is NOT declared here. PAGE_SIZE, PAGE_SHIFT, PAGE_MASK,
// PAGE_ADDRESS and PAGE_ALIGN_UP all live in vtypes.h, because they are needed
// by the virtual memory manager, the VMX cartridge loader and the framebuffer
// code before any physical page exists, and three headers each defining their own
// copy is how two subsystems end up disagreeing about which page an address
// belongs to.
//
// The one thing this header adds is documentation: it is where a reader looks
// to find out what a page IS, so the explanation lives here and the arithmetic
// lives next to the types it operates on.

// ----------------------------------------------------------------------------
// USAGE TAGS
//
// Three states, not two. "Used" alone cannot distinguish a page holding the
// kernel from a page holding a cartridge's heap, and the difference matters for
// two reasons: the OOBE has to report memory use by category to be credible
// about how much a game can have, and a cartridge's pages have to be reclaimable
// in one pass when it exits without walking every allocation it ever made.
// ----------------------------------------------------------------------------

typedef enum {
    PAGE_FREE = 0,
    PAGE_USED_KERNEL,       // kernel image, data structures, page tables
    PAGE_USED_RESERVED,     // firmware, MMIO, BIOS, the bootloader
    PAGE_USED_USER,         // a cartridge's memory
    PAGE_COUNT              // not a state: the number of states
} page_state_t;

// ----------------------------------------------------------------------------
// SUMMARY
//
// What pmm_init computed. Filled once and then only read, so the shell can ask
// "how much memory do I have" without walking the bitmap.
// ----------------------------------------------------------------------------

typedef struct {
    uint32_t total_pages;           // every page the map described
    uint32_t usable_pages;          // available minus everything reserved
    uint32_t free_pages;            // usable and not yet handed out
    uint32_t reserved_pages;
    uint32_t kernel_pages;
    uint32_t user_pages;            // currently held by cartridges
    uint32_t bitmap_pages;          // pages the allocator spends on itself
    uint32_t highest_address;       // one past the last page in the map
} pmm_info_t;

// ----------------------------------------------------------------------------
// INITIALISATION
// ----------------------------------------------------------------------------

// Walk the multiboot memory map, reserve the fixed regions, place the bitmap,
// and mark everything. Prints a summary. Returns false only if there is not
// enough memory for the bitmap itself, which on a 32MB machine would mean
// something is very wrong.
bool pmm_init(void);

// A memory-map summary computed independently of the bitmap, for the boot log
// and for the self test. Safe to call before pmm_init because it touches
// nothing the allocator owns.
void pmm_get_map_summary(multiboot_memory_summary_t* out);

// ----------------------------------------------------------------------------
// ALLOCATION
// ----------------------------------------------------------------------------

// Allocate one page, zeroed. Returns 0 if there is nothing left.
//
// The page is zeroed because almost every caller wants that: page tables, a
// cartridge's code section, and a fresh stack all need it, and a separate
// memset at every call site is how one call site gets forgotten. The cost is a
// 4KB write on a path that is not usually hot; the exception is a game
// allocating a megabyte of video frames sixty times a second, which uses
// pmm_alloc_page_raw instead.
uint32_t pmm_alloc_page(void);

// Allocate one page without clearing it. Only for a caller that is about to
// overwrite every byte, such as a DMA buffer being filled from storage.
uint32_t pmm_alloc_page_raw(void);

// Return a page. The address must be exactly what came out of an allocation;
// there is no rounding, because rounding would silently accept a pointer that
// was never a page and hide a bug in the caller.
void pmm_free_page(uint32_t address);

// Return a contiguous run of pages. This is a linear scan from the first free
// page, not a best-fit search, which means it is O(total pages) in the worst
// case. That is acceptable because the only callers are the page-table builder
// and the bootloader store, neither of which runs in a tight loop.
//
// Returns 0 if no run of that size exists. The bitmap is not modified in that
// case, so the caller can report the failure without having to undo anything.
uint32_t pmm_alloc_pages(uint32_t count);

// Return a run allocated with pmm_alloc_pages. The address and count must match
// what was allocated; a mismatch is ignored rather than corrupting the map,
// because the alternative is turning one caller's mistake into a leak in a
// completely unrelated part of the system.
void pmm_free_pages(uint32_t address, uint32_t count);

// ----------------------------------------------------------------------------
// QUERIES
// ----------------------------------------------------------------------------

// What is this page being used for. PAGE_FREE for an address outside every
// region the map described, which is how a caller distinguishes "not ours" from
// "ours and free".
page_state_t pmm_page_state(uint32_t address);

// A run of 'count' contiguous pages, all free. The heap and the page table
// builder both need to know this before committing.
bool pmm_is_range_free(uint32_t address, uint32_t count);

// Every page in the range is used, and used for the given purpose. Used by the
// reclaimer, which must not free a page belonging to something else.
bool pmm_range_has_state(uint32_t address, uint32_t count, page_state_t state);

// Mark a range with a specific state. Only pmm internals and the reclaimer
// should call this: a driver that marks pages it did not allocate will
// eventually have its pages taken away underneath it.
void pmm_set_state(uint32_t address, uint32_t count, page_state_t state);

// ----------------------------------------------------------------------------
// RESERVED REGIONS
//
// Named regions the loader had to protect because the memory map does not
// describe them. Each is registered rather than hard-coded in the mark loop so
// the boot log can list them and a developer can see what was taken.
// ----------------------------------------------------------------------------

bool pmm_reserve_range(uint32_t base, uint32_t length, const char* reason);

// List every named reservation with its address range and reason. Called by the
// boot log and by the kernel debug menu.
uint32_t pmm_dump_reservations(void);

// ----------------------------------------------------------------------------
// SELF TEST
//
// Walks every page, checks that the bitmap's own consistency holds, and
// confirms that the total accounting adds up. This is what the "memory test"
// boot menu entry runs, and it is the only way to find a bit-shift bug in the
// allocator before a cartridge hits it at run time.
//
// Returns true if the allocator is self-consistent. The counts are filled in
// either way so a failure can be reported rather than merely signalled.
bool pmm_self_test(pmm_info_t* out);

// Print the summary. Called by pmm_init and from the debug menu.
void pmm_dump(void);

#endif /* VOLTRAPLAY_PMM_H */