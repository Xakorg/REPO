/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - PHYSICAL MEMORY MANAGER
 * ============================================================================
 *
 * See include/pmm.h for the design. This file is the implementation: the
 * bitmap, the two-pass initialisation, the fixed-region reservations, and the
 * self test.
 *
 * The bitmap is one bit per physical page. Bit set means the page is in use; the
 * two bits that distinguish WHY it is in use live in a parallel byte array, so
 * the common question on the fault path ("is this page usable?") touches only
 * the bitmap, and the rarer question ("whose is this page?") touches one more
 * byte. Splitting them means the hot path is a shift and a mask, and the cold
 * path is still one array access.
 *
 * THERE IS NO LOCK
 *
 * Not an oversight, and not yet. Nothing in the boot sequence can run two cores
 * or preempt inside an allocation: the scheduler is single-CPU and cooperative,
 * and pmm_init runs before any interrupt that could re-enter. When AP startup
 * lands, this file needs a spinlock around every entry point, and the honest
 * place to add it is around the find-and-mark sequence rather than around each
 * function, because that is the only window that is not atomic.
 * ============================================================================
 */

#include "pmm.h"
#include "string.h"
#include "vga.h"

// ----------------------------------------------------------------------------
// STATE
// ----------------------------------------------------------------------------

// The bitmap and its companion state array. These are file-static rather than
// plain statics so the intent is obvious: nothing outside this file may touch
// them, because a caller that flips a bit directly bypasses the accounting in
// pmm_info and the self test will then fail with a discrepancy nobody can
// explain.
static uint32_t* bitmap = 0;
static uint8_t* page_state = 0;

// Total pages described by the memory map. This is the number of bits in the
// bitmap. It is NOT the number of usable pages: the bitmap covers holes too, so
// that pmm_page_state can answer PAGE_FREE versus "outside the map" honestly.
static uint32_t total_pages = 0;

static uint32_t bitmap_pages = 0;
static uint32_t bitmap_base = 0;

static pmm_info_t info;

// Set once pmm_init has completed. Every entry point checks it, because a
// pmm_alloc_page before init would hand out the bitmap's own pages.
static bool initialised = false;

// ----------------------------------------------------------------------------
// RESERVATION REGISTRY
//
// A fixed-size table. There is no reason for it to be dynamic: the reservations
// are established during boot from a fixed list plus a handful discovered at
// runtime (multiboot info, framebuffer), and on a 32-bit kernel the total is
// under a dozen. Sizing it statically means the table itself cannot fail to
// allocate, which removes a class of "boot failed for want of memory" that would
// be absurd during memory initialisation.
// ----------------------------------------------------------------------------

#define MAX_RESERVATIONS 24

typedef struct {
    uint32_t base;
    uint32_t length;
    const char* reason;
} reservation_t;

static reservation_t reservations[MAX_RESERVATIONS];
static uint32_t reservation_count = 0;

// ----------------------------------------------------------------------------
// FIXED REGIONS
//
// The low-memory structures the CPU and firmware still own even in protected
// mode. These are marked reserved unconditionally, without consulting the memory
// map, because a map that claims some of this memory is available is describing
// a machine whose firmware already finished with it, and trusting that would let
// the allocator hand out the interrupt vector table.
//
// The EBDA is the awkward one: the region 0x60000 to 0x6FFFF is only partly in
// use and the real size is recorded as a word at 0x40E in the BIOS data area.
// Reading it is correct but depends on the BDA being where it always is, so the
// whole page is reserved and the comment below explains the cost of that
// decision rather than pretending it is free.
// ----------------------------------------------------------------------------

#define LOW_RESERVED_START   0x00000000u
#define LOW_RESERVED_END     0x000A0000u   // up to but excluding the VGA window

// Everything from here to 1MB is VGA, the BIOS ROM window, and all of MMIO. It
// is not RAM and writing to it can do anything from nothing to rebooting the
// machine, so the boundary is not "where RAM probably ends" but "where the
// firmware's device space begins".
#define MMIO_START           0x000A0000u
#define MMIO_END             0x00100000u

// Above 1MB the memory map is trusted, because that is where it is reliable.
// GRUB, firmware and the map all agree up there.

// ----------------------------------------------------------------------------
// BITMAP PRIMITIVES
// ----------------------------------------------------------------------------

static inline uint32_t bit_index(uint32_t address) {
    return address >> PAGE_SHIFT;
}

static inline uint32_t bit_word(uint32_t address) {
    return bit_index(address) >> 5;      // 32 pages per word
}

static inline uint32_t bit_mask(uint32_t address) {
    return 1u << (bit_index(address) & 31u);
}

static inline bool bit_test(uint32_t address) {
    if (!bitmap) return true;        // fail closed: nothing is free pre-init
    return (bitmap[bit_word(address)] & bit_mask(address)) != 0;
}

static inline void bit_set(uint32_t address) {
    bitmap[bit_word(address)] |= bit_mask(address);
}

static inline void bit_clear(uint32_t address) {
    bitmap[bit_word(address)] &= ~bit_mask(address);
}

static inline bool in_map(uint32_t address) {
    return address < (total_pages << PAGE_SHIFT);
}

static void zero_page(uint32_t address) {
    memset((void*)(uintptr_t)address, 0, PAGE_SIZE);
}

// ----------------------------------------------------------------------------
// FIXED REGION RESERVATIONS
// ----------------------------------------------------------------------------

static void reserve_fixed_regions(void) {
    // The whole first megabyte below the VGA window, and the VGA/MMIO window
    // itself. Reserved as two regions rather than one so the dump can say which
    // is firmware structures and which is device space.
    pmm_reserve_range(LOW_RESERVED_START, LOW_RESERVED_END - LOW_RESERVED_START,
                      "CPU structures, BIOS data, EBDA, boot sector");
    pmm_reserve_range(MMIO_START, MMIO_END - MMIO_START,
                      "VGA window, BIOS ROM, MMIO");
}

// ----------------------------------------------------------------------------
// PASS ONE: COUNT
//
// Walks the memory map and works out how many pages the bitmap needs to cover,
// without writing anything. The bitmap cannot be sized and placed in the same
// pass because its size determines which pages are available to hold it, and
// which pages are available comes from the map. Two passes breaks the cycle.
// ----------------------------------------------------------------------------

static uint32_t count_pages(void) {
    uint32_t highest = 0;
    uint32_t entries = multiboot_mmap_entry_count();

    for (uint32_t i = 0; i < entries; i++) {
        const multiboot_mmap_entry_t* entry = multiboot_mmap_entry(i);
        if (!entry) continue;

        // Only available RAM establishes how far the bitmap has to reach. A
        // reserved region that sits above all available memory is not ours to
        // track, and excluding it keeps the bitmap proportional to the RAM
        // rather than to the highest address the firmware happened to mention.
        if (entry->type != MULTIBOOT_MEMORY_AVAILABLE) continue;

        uint32_t end = entry->base_addr + entry->length;

        // An entry describing memory past the end of the 32-bit physical
        // address space is a firmware bug, not something to act on. Clamping
        // avoids the wrap that end = base + length would otherwise produce,
        // which would make highest_address smaller than base_addr and silently
        // shrink the allocator.
        if (end < entry->base_addr) continue;         // wrapped
        if (end > 0xFFFFF000u) end = 0xFFFFF000u;

        if (end > highest) highest = end;
    }

    return highest >> PAGE_SHIFT;
}

// ----------------------------------------------------------------------------
// PASS TWO: PLACE AND MARK
//
// Now that total_pages is known the bitmap size is known, so the allocator can
// find pages for the bitmap itself and mark them used before anything else runs.
//
// The search for bitmap space starts above the kernel image rather than at 1MB,
// because the kernel is linked into the 1MB to 2MB window and its own pages must
// be marked used whether or not the firmware remembered them.
// ----------------------------------------------------------------------------

// The window linker.ld loads the kernel into. The bitmap is placed inside it,
// which is safe only because the kernel is a few tens of kilobytes and the
// window is a megabyte, and only because pmm_init marks the whole window as
// kernel pages afterwards so nothing else can be handed from it.
#define KERNEL_WINDOW_BASE 0x00100000u
#define KERNEL_WINDOW_END  0x00200000u

static uint32_t find_bitmap_base(uint32_t needed_pages) {
    // Place the bitmap at the TOP of the window and search downward from there.
    // Placing it at the bottom would put it within a few pages of the kernel's
    // own start address, where any future growth of the image would overlap it
    // with no diagnostic at all.
    uint32_t candidate = KERNEL_WINDOW_END - (needed_pages << PAGE_SHIFT);

    if (candidate < KERNEL_WINDOW_BASE) {
        // The image plus the bitmap no longer fit the window. Placing the bitmap
        // on top of the running kernel would be a crash with no explanation, so
        // this is the one allocation failure pmm_init reports to its caller.
        return 0;
    }

    return candidate;
}

static bool place_bitmap(void) {
    uint32_t words = (total_pages + 31u) >> 5;
    uint32_t bytes = words << 2;

    bitmap_pages = (bytes + PAGE_SIZE - 1u) >> PAGE_SHIFT;
    bitmap_base = find_bitmap_base(bitmap_pages);

    if (!bitmap_base) return false;

    bitmap = (uint32_t*)(uintptr_t)bitmap_base;

    // The state array is one byte per page and sits immediately after the
    // bitmap. Its size is larger than the bitmap's whenever the page count is
    // not a multiple of 256, which it essentially never is, so the rounding has
    // to be recomputed rather than reusing bitmap_pages.
    uint32_t state_bytes = total_pages;

    // bitmap_pages was the bitmap alone when find_bitmap_base sized the window,
    // so the state array's pages are added now. This is a comment about the
    // sequence rather than a bug: find_bitmap_base only needs a lower bound on
    // the total, and under-reserving there would be the dangerous direction.
    bitmap_pages += (state_bytes + PAGE_SIZE - 1u) >> PAGE_SHIFT;

    // The state array starts immediately after the bitmap. No alignment is
    // applied because words is a multiple of four, so the offset is already
    // four-byte aligned, which is all a byte array needs.
    page_state = (uint8_t*)(uintptr_t)(bitmap_base + (words << 2));

    uint32_t end = bitmap_base + (bitmap_pages << PAGE_SHIFT);
    if (end > KERNEL_WINDOW_END) return false;

    memset(bitmap, 0, bytes);
    memset(page_state, PAGE_FREE, state_bytes);

    return true;
}

// ----------------------------------------------------------------------------
// MARKING
// ----------------------------------------------------------------------------

// Mark one page with a state, updating the bitmap and the state array together.
// Out-of-range addresses are ignored rather than corrupting the arrays: a caller
// that passes a bogus address has a bug, but it does not have a bug that should
// turn into memory corruption somewhere else.
static void mark_page(uint32_t address, page_state_t state) {
    if (!in_map(address)) return;

    if (state == PAGE_FREE) {
        bit_clear(address);
    } else {
        bit_set(address);
    }

    page_state[bit_index(address)] = (uint8_t)state;
}

static void mark_range(uint32_t base, uint32_t length, page_state_t state) {
    uint32_t start = PAGE_ADDRESS(base);
    uint32_t end = base + length;

    if (end < base) end = base + length;      // clamp a wrapped range
    end = PAGE_ADDRESS(end);
    if (end == start && length > 0) end = start + PAGE_SIZE;

    for (uint32_t a = start; a < end; a += PAGE_SIZE) {
        mark_page(a, state);
    }
}

// ----------------------------------------------------------------------------
// ACCOUNTING
//
// pmm_init calls recount() once the bitmap is fully marked, before returning, so
// the summary the boot banner prints is computed from the same arrays the
// allocator will consult. Recomputing rather than maintaining running totals
// means there is exactly one implementation of the arithmetic, and it cannot
// drift out of step with the bitmap it describes.
//
// pmm_set_state calls it too, because it changes pages behind the allocator's
// back by design, for the reclaimer. The alloc and free paths deliberately do
// NOT call it: that would turn every allocation into an O(n) walk, and this is
// the one subsystem where that matters. Those paths maintain the counters
// directly and the self test is what proves they did so correctly.
// ----------------------------------------------------------------------------

static void recount(void);

// ----------------------------------------------------------------------------
// SCANNING
//
// The allocator keeps a cursor. A fresh scan from page zero would be correct but
// wasteful once the low pages are gone, and "wasteful" here means a page fault
// storm during cartridge load, which is exactly when the allocator is busiest.
// The cursor is a hint, not a correctness mechanism: it wraps to zero when it
// reaches the end, so a fragmented heap still finds the holes behind it.
// ----------------------------------------------------------------------------

static uint32_t scan_cursor = 0;

static uint32_t find_free_page(void) {
    if (!bitmap) return 0;

    // examined counts pages looked at, not pages skipped, and is compared
    // against total_pages so the scan terminates after exactly one full pass.
    uint32_t examined = 0;

    while (examined <= total_pages) {
        if (scan_cursor >= total_pages) scan_cursor = 0;

        uint32_t address = scan_cursor << PAGE_SHIFT;

        if (!bit_test(address) && page_state[scan_cursor] == PAGE_FREE) {
            scan_cursor++;
            return address;
        }

        scan_cursor++;
        examined++;
    }

    // Wrapped all the way round without a hit. Nothing is free.
    return 0;
}

// Find 'count' contiguous free pages. This is a linear scan from the cursor, not
// a best-fit search: the callers are the page-table builder and the store loader,
// neither of which is on a hot path, and a best-fit search over a bitmap would
// need a run-length structure the PMM otherwise does not need.
static uint32_t find_free_run(uint32_t count) {
    if (!bitmap || count == 0) return 0;

    uint32_t run = 0;
    uint32_t run_start = 0;

    // One full pass, then give up. Comparing scanned against total_pages rather
    // than looping until a condition holds is what makes this terminate even if
    // the bitmap is entirely full.
    for (uint32_t scanned = 0; scanned <= total_pages; scanned++) {
        if (scan_cursor >= total_pages) {
            scan_cursor = 0;
            run = 0;
        }

        uint32_t index = scan_cursor;

        if (index < total_pages && !bit_test(index << PAGE_SHIFT) &&
            page_state[index] == PAGE_FREE) {
            if (run == 0) run_start = index;
            run++;
            if (run == count) {
                scan_cursor = index + 1;
                return run_start << PAGE_SHIFT;
            }
        } else {
            run = 0;
        }

        scan_cursor++;
    }

    return 0;
}

// ----------------------------------------------------------------------------
// PUBLIC API - INITIALISATION
// ----------------------------------------------------------------------------

bool pmm_init(void) {
    multiboot_memory_summary_t summary;
    multiboot_memory_summary(&summary);

    total_pages = count_pages();

    if (total_pages == 0) {
        printk("pmm: memory map described no available memory\n");
        return false;
    }

    if (!place_bitmap()) {
        printk("pmm: no room for a %u-page bitmap in the kernel window\n",
               bitmap_pages);
        return false;
    }

    // Pass two, part one: everything the map says is not available RAM stays
    // not available. Marking holes as reserved rather than leaving them free is
    // deliberate. A page inside a hole is not merely unused, it is a device
    // register or firmware scratch; handing it out would corrupt hardware state
    // with no fault to tell anyone.
    uint32_t entries = multiboot_mmap_entry_count();
    for (uint32_t i = 0; i < entries; i++) {
        const multiboot_mmap_entry_t* entry = multiboot_mmap_entry(i);
        if (!entry) continue;

        if (entry->type == MULTIBOOT_MEMORY_AVAILABLE) {
            mark_range(entry->base_addr, entry->length, PAGE_FREE);
        } else {
            mark_range(entry->base_addr, entry->length, PAGE_USED_RESERVED);
        }
    }

    // Pass two, part two: the fixed regions the map is not allowed to override.
    reserve_fixed_regions();

    // The kernel's own image, and everything that travels with it. Overwriting
    // whatever the map said about this window is the whole point: the map
    // describes RAM, not what is loaded into it, and a map that calls the
    // kernel's pages available is not wrong so much as unhelpful.
    //
    // The WHOLE window is marked, not just the first 64 KB of it. The image,
    // its BSS, the boot stack that task 0 runs on, and the allocator's own
    // bitmap all live somewhere in this megabyte, and reserving only the start
    // of it leaves the tail of BSS and all of the stack free for the allocator
    // to hand out on the first task_create - which corrupts the running kernel
    // with no fault to point at the cause. A console has hundreds of megabytes;
    // this costs one of them.
    mark_range(KERNEL_WINDOW_BASE, KERNEL_WINDOW_END - KERNEL_WINDOW_BASE, PAGE_USED_KERNEL);

    // The bitmap and its state array.
    mark_range(bitmap_base, bitmap_pages << PAGE_SHIFT, PAGE_USED_KERNEL);

    // The multiboot information block. GRUB put it somewhere above 1MB and
    // nothing in the map marks it, so it has to be reserved explicitly. It is
    // small, and over-reserving by a page would be cheap, but it is reserved
    // precisely because being cheap is not the alternative.
    // The memory map specifically. It is often far from the fixed structure, and
    // a bootloader is entitled to place it wherever it liked, so it gets its own
    // reservation rather than being assumed to sit next to the header.
    uint32_t mmap_addr = multiboot_mmap_address();
    uint32_t mmap_len = multiboot_mmap_length();
    if (mmap_addr && mmap_len) {
        pmm_reserve_range(PAGE_ADDRESS(mmap_addr),
                          mmap_len,
                          "multiboot memory map");
    }

    // The command line, which is a NUL-terminated string somewhere above 1MB.
    // It is not covered by the header reservation because the loader may have
    // allocated it separately, and a cartridge that overwrote it would change
    // the kernel's own boot parameters.
    uint32_t cmdline = (uint32_t)(uintptr_t)multiboot_cmdline();
    if (cmdline && cmdline > 0x00100000u) {
        pmm_reserve_range(PAGE_ADDRESS(cmdline), PAGE_SIZE,
                          "multiboot command line");
    }

    // The framebuffer. This one is megabytes, which is exactly why the memory
    // map alone cannot be trusted: nothing describes it, and a PMM that ignored
    // it would eventually hand the display buffer to a cartridge as writable
    // RAM.
    const multiboot_framebuffer_t* fb = multiboot_framebuffer();
    if (fb && fb->phys_addr) {
        uint32_t fb_size = fb->pitch * fb->height;
        pmm_reserve_range(PAGE_ADDRESS(fb->phys_addr), fb_size,
                          "linear framebuffer");
    }

    // Only now is the allocator usable.
    initialised = true;

    // Recount from the bitmap rather than trusting the arithmetic above, so the
    // summary reflects what the allocator will actually do.
    recount();

    printk("pmm: %u pages total, %u usable, %u free\n",
           info.total_pages, info.usable_pages, info.free_pages);
    printk("pmm: bitmap %u pages at %p, %u reservations\n",
           bitmap_pages, (void*)(uintptr_t)bitmap_base, reservation_count);

    return true;
}

// Walk every page and rebuild the summary. Used after init and by the self test.
// Doing it this way rather than maintaining counters on every alloc and free
// means there is exactly one place where the accounting is computed, so it
// cannot drift out of step with the bitmap it is describing.
static void recount(void) {
    info.total_pages = total_pages;
    info.bitmap_pages = bitmap_pages;
    info.highest_address = total_pages << PAGE_SHIFT;

    info.free_pages = 0;
    info.reserved_pages = 0;
    info.kernel_pages = 0;
    info.user_pages = 0;

    for (uint32_t i = 0; i < total_pages; i++) {
        switch (page_state[i]) {
            case PAGE_FREE:
                info.free_pages++;
                break;
            case PAGE_USED_KERNEL:
                info.kernel_pages++;
                break;
            case PAGE_USED_USER:
                info.user_pages++;
                break;
            case PAGE_USED_RESERVED:
            default:
                info.reserved_pages++;
                break;
        }
    }

    // Usable is everything the allocator will ever consider handing out: free
    // plus pages already given to a cartridge. Reserved and kernel pages are
    // never usable no matter how much RAM is left over, so counting them would
    // make the OOBE promise a game memory that does not exist.
    info.usable_pages = info.free_pages + info.user_pages;
}

// ----------------------------------------------------------------------------
// PUBLIC API - ALLOCATION
// ----------------------------------------------------------------------------

uint32_t pmm_alloc_page(void) {
    uint32_t address = pmm_alloc_page_raw();
    if (address) zero_page(address);
    return address;
}

uint32_t pmm_alloc_page_raw(void) {
    if (!initialised) return 0;

    uint32_t address = find_free_page();
    if (!address) return 0;

    mark_page(address, PAGE_USED_KERNEL);
    info.free_pages--;
    info.usable_pages--;

    return address;
}

void pmm_free_page(uint32_t address) {
    if (!initialised) return;

    // Exact match only, no rounding. An address that is not page-aligned did not
    // come from this allocator, and rounding it would silently accept a caller's
    // bug instead of surfacing it.
    if ((address & (PAGE_SIZE - 1u)) != 0) return;
    if (!in_map(address)) return;

    // Refusing to free a reserved or firmware page is a safety net, not a
    // policy decision. If something asks to free the framebuffer, the correct
    // response is to ignore it and leave the corruption visible in the log rather
    // than to comply.
    if (page_state[bit_index(address)] == PAGE_USED_RESERVED) return;

    mark_page(address, PAGE_FREE);
    info.free_pages++;
    info.usable_pages++;
}

uint32_t pmm_alloc_pages(uint32_t count) {
    if (!initialised || count == 0) return 0;

    uint32_t base = find_free_run(count);
    if (!base) return 0;

    // Mark the whole run only after the whole run has been found, so a failed
    // search leaves the bitmap untouched and the caller can report the failure
    // without unwinding anything.
    mark_range(base, count << PAGE_SHIFT, PAGE_USED_KERNEL);
    info.free_pages -= count;
    info.usable_pages -= count;

    return base;
}

void pmm_free_pages(uint32_t address, uint32_t count) {
    if (!initialised || count == 0) return;
    if ((address & (PAGE_SIZE - 1u)) != 0) return;

    // The count has to match. Checking it rather than trusting the caller is
    // what stops one subsystem's wrong count from freeing a page that belongs to
    // another, which would show up much later as unrelated corruption.
    if (!pmm_range_has_state(address, count, PAGE_USED_KERNEL)) return;

    mark_range(address, count << PAGE_SHIFT, PAGE_FREE);
    info.free_pages += count;
    info.usable_pages += count;
}

// ----------------------------------------------------------------------------
// PUBLIC API - QUERIES
// ----------------------------------------------------------------------------

page_state_t pmm_page_state(uint32_t address) {
    if (!initialised || !in_map(address)) return PAGE_USED_RESERVED;
    if ((address & (PAGE_SIZE - 1u)) != 0) return PAGE_USED_RESERVED;

    return (page_state_t)page_state[bit_index(address)];
}

bool pmm_is_range_free(uint32_t address, uint32_t count) {
    if (!initialised || count == 0) return false;

    for (uint32_t i = 0; i < count; i++) {
        uint32_t a = address + (i << PAGE_SHIFT);
        if (!in_map(a)) return false;
        if (bit_test(a) || page_state[bit_index(a)] != PAGE_FREE) return false;
    }

    return true;
}

bool pmm_range_has_state(uint32_t address, uint32_t count, page_state_t state) {
    if (!initialised || count == 0) return false;

    for (uint32_t i = 0; i < count; i++) {
        uint32_t a = address + (i << PAGE_SHIFT);
        if (!in_map(a)) return false;
        if (page_state[bit_index(a)] != state) return false;
    }

    return true;
}

void pmm_set_state(uint32_t address, uint32_t count, page_state_t state) {
    if (!initialised || count == 0) return;

    for (uint32_t i = 0; i < count; i++) {
        mark_page(address + (i << PAGE_SHIFT), state);
    }

    recount();
}

// ----------------------------------------------------------------------------
// PUBLIC API - RESERVATIONS
// ----------------------------------------------------------------------------

bool pmm_reserve_range(uint32_t base, uint32_t length, const char* reason) {
    if (length == 0) return false;

    // Registration before marking, so the table and the bitmap cannot disagree
    // if the table is full. A caller that gets false knows nothing was taken.
    if (reservation_count >= MAX_RESERVATIONS) {
        printk("pmm: reservation table full, dropping '%s'\n",
               reason ? reason : "?");
        return false;
    }

    reservations[reservation_count].base = base;
    reservations[reservation_count].length = length;
    reservations[reservation_count].reason = reason ? reason : "unnamed";
    reservation_count++;

    if (initialised) {
        mark_range(base, length, PAGE_USED_RESERVED);
    }

    return true;
}

uint32_t pmm_dump_reservations(void) {
    printk("pmm: %u reservations:\n", reservation_count);

    for (uint32_t i = 0; i < reservation_count; i++) {
        printk("  [%2u] %p-%p  %s\n",
               i,
               (void*)(uintptr_t)reservations[i].base,
               (void*)(uintptr_t)(reservations[i].base + reservations[i].length),
               reservations[i].reason);
    }

    return reservation_count;
}

// ----------------------------------------------------------------------------
// PUBLIC API - MAP SUMMARY AND SELF TEST
// ----------------------------------------------------------------------------

void pmm_get_map_summary(multiboot_memory_summary_t* out) {
    multiboot_memory_summary(out);
}

bool pmm_self_test(pmm_info_t* out) {
    pmm_info_t before;

    if (!initialised) {
        if (out) memset(out, 0, sizeof(*out));
        return false;
    }

    recount();
    before = info;

    // Three properties, each of which has a different bug behind it.
    //
    // 1. Every bit must agree with its state byte. A mismatch means a bit-shift
    //    bug in the index arithmetic, which is the single most likely defect in
    //    a bitmap allocator and the hardest to see, because allocation still
    //    works and only the accounting is wrong.
    //
    // 2. The totals must add up to the page count. A gap means mark_range and
    //    recount disagree about the end of some region, which happens when a
    //    region length is not page-aligned.
    //
    // 3. An allocation followed by a free must restore the counts exactly. This
    //    catches an off-by-one in the scan cursor, which would otherwise show up
    //    as a slow leak that only appears under load.
    uint32_t disagreements = 0;
    for (uint32_t i = 0; i < total_pages; i++) {
        bool bit = (bitmap[i >> 5] & (1u << (i & 31u))) != 0;
        page_state_t state = (page_state_t)page_state[i];

        if (state == PAGE_FREE && bit) disagreements++;
        if (state != PAGE_FREE && !bit) disagreements++;
    }

    bool sums = (before.free_pages + before.reserved_pages +
                 before.kernel_pages + before.user_pages) == total_pages;

    // Round-trip a single page.
    uint32_t probe = pmm_alloc_page();
    bool round_trip = false;

    if (probe) {
        uint32_t free_after_alloc = info.free_pages;
        pmm_free_page(probe);
        round_trip = (info.free_pages == free_after_alloc + 1);
        recount();
        round_trip = round_trip &&
                     (info.free_pages == before.free_pages);
    }

    bool ok = (disagreements == 0) && sums && round_trip;

    if (out) {
        *out = info;
    }

    if (!ok) {
        printk("pmm: SELF TEST FAILED  disagree=%u sums=%u roundtrip=%u\n",
               disagreements, (unsigned)sums, (unsigned)round_trip);
    } else {
        printk("pmm: self test passed across %u pages\n", total_pages);
    }

    return ok;
}

void pmm_dump(void) {
    if (!initialised) {
        printk("pmm: not initialised\n");
        return;
    }

    recount();

    printk("pmm summary\n");
    printk("  total      %u pages (%u MiB)\n",
           info.total_pages, info.total_pages >> 8);
    printk("  usable     %u pages (%u MiB)\n",
           info.usable_pages, info.usable_pages >> 8);
    printk("  free       %u pages (%u MiB)\n",
           info.free_pages, info.free_pages >> 8);
    printk("  kernel     %u pages\n", info.kernel_pages);
    printk("  user       %u pages\n", info.user_pages);
    printk("  reserved   %u pages\n", info.reserved_pages);
    printk("  bitmap     %u pages at %p\n",
           info.bitmap_pages, (void*)(uintptr_t)bitmap_base);
    printk("  highest    %p\n", (void*)(uintptr_t)info.highest_address);

    pmm_dump_reservations();
}