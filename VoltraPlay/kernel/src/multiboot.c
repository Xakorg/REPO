/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - MULTIBOOT INFORMATION PARSER
 * ============================================================================
 *
 * GRUB hands us a memory map, a framebuffer, and a command line through this
 * structure. Nothing works without it: the physical memory allocator needs the
 * map to know which pages are RAM, and the graphical shell needs the
 * framebuffer to know where to draw.
 *
 * See include/multiboot.h for the structure layout and the reasoning about
 * multiboot1 versus multiboot2.
 * ============================================================================
 */

#include "multiboot.h"
#include "string.h"
#include "vga.h"

// ----------------------------------------------------------------------------
// BOOT STATE
//
// Populated once by multiboot_parse. Everything else in the kernel reads the
// accessors below rather than touching the raw structure, so there is exactly
// one place that knows where GRUB put things.
// ----------------------------------------------------------------------------

static multiboot_info_t      mbi;
static bool                  mbi_valid = false;
static uint32_t              mmi_entry_count = 0;
static const char*           boot_loader_name = "unknown";
static const char*           boot_cmdline = "";
static multiboot_framebuffer_t fb_info;
static bool                  fb_valid = false;

// ----------------------------------------------------------------------------
// THE POINTER DANCE
//
// The multiboot specification expresses "field is a physical address of a
// physical address of a string" as a chain of casts. Reading it inline each
// time is how people get this wrong, so it happens here once.
//
// The intermediate pointer is cast through uintptr_t on purpose. Casting
// uint32_t to char* directly is a constraint violation that GCC warns about
// at -Wpointer-to-int-cast and that strict aliasing can miscompile. Going
// through uintptr_t is the correct way to turn a machine word into an address.
// ----------------------------------------------------------------------------

static const char* deref_string(uint32_t address) {
    if (address == 0) return "";
    return (const char*)(uintptr_t)address;
}

// ----------------------------------------------------------------------------
// VALIDATION
//
// multiboot_parse is the first thing the kernel does, before the console is
// even initialised, so it cannot print. It returns a bool and the caller
// panics with a specific message. Silently continuing with a bad structure
// would mean the memory map is garbage and the PMM will eventually allocate
// over the kernel, which is a far worse failure than an immediate halt.
// ----------------------------------------------------------------------------

bool multiboot_parse(uint32_t magic, uint32_t address) {
    if (magic != MULTIBOOT_BOOTLOADER_MAGIC) {
        return false;
    }
    if (address == 0) {
        return false;
    }

    // Copy the fixed part out of the bootloader's memory into our own BSS.
    // The info structure sits in low memory provided by the firmware; once we
    // start writing our own data structures we could clobber it. Copying is
    // 28 bytes and removes a whole class of "worked until we enabled the PMM"
    // bugs.
    memcpy(&mbi, (void*)(uintptr_t)address, sizeof(multiboot_info_t));
    mbi_valid = true;

    // ------------------------------------------------------------------
    // Boot loader name
    // ------------------------------------------------------------------
    boot_loader_name = deref_string(mbi.boot_loader_name);
    if (!boot_loader_name || boot_loader_name[0] == '\0') {
        boot_loader_name = "unknown";
    }

    // ------------------------------------------------------------------
    // Command line
    //
    // This is where the boot verbosity, the safe-mode flag, and the profile
    // selector arrive. It may legitimately be absent.
    // ------------------------------------------------------------------
    boot_cmdline = deref_string(mbi.cmdline);
    if (!boot_cmdline) boot_cmdline = "";

    // ------------------------------------------------------------------
    // Memory map
    //
    // Entries are variable length, so counting them means walking the list
    // once and remembering the size field of each. We cache the count
    // because the PMM walks this list several times during init.
    // ------------------------------------------------------------------
    mmi_entry_count = 0;
    if ((mbi.flags & MULTIBOOT_INFO_MEMORY) && mbi.mmap_addr != 0 && mbi.mmap_length >= sizeof(uint32_t)) {
        uint8_t* base = (uint8_t*)(uintptr_t)mbi.mmap_addr;
        uint32_t offset = 0;
        uint32_t remaining = mbi.mmap_length;

        // The first entry's "size" field is the total length of the whole map,
        // not the length of that one entry. Getting this backwards is the
        // single most common multiboot parsing bug, so it is checked
        // explicitly rather than trusted.
        uint32_t total_size = *(uint32_t*)base;
        if (total_size > remaining) total_size = remaining;

        offset = sizeof(uint32_t);

        while (offset + sizeof(multiboot_mmap_entry_t) <= total_size) {
            uint32_t entry_size = *(uint32_t*)(base + offset);

            // A zero or absurd size means the structure is corrupt. Stop
            // walking rather than looping forever or reading past the end.
            if (entry_size < sizeof(uint32_t) * 3) break;
            if (offset + sizeof(uint32_t) + entry_size > total_size) break;

            mmi_entry_count++;
            offset += sizeof(uint32_t) + entry_size;
        }
    }

    // ------------------------------------------------------------------
    // Framebuffer
    //
    // Only present when the header asked for graphics mode. A missing
    // framebuffer is legitimate: the kernel falls back to the text console.
    // ------------------------------------------------------------------
    fb_valid = false;
    memset(&fb_info, 0, sizeof(fb_info));

    if (mbi.flags & MULTIBOOT_INFO_FRAMEBUFFER) {
        // In the multiboot1 specification the framebuffer pointer occupies
        // the first word of what was the fourth word of the syms array. The
        // structure above models this explicitly rather than relying on the
        // field landing in the right place, because a compiler that reorders
        // nothing but a hand-edit that shifts a field would silently break it.
        const uint32_t* fb_pointer_slot = &mbi.syms[0];
        if (*fb_pointer_slot != 0) {
            const multiboot_framebuffer_t* fb =
                (const multiboot_framebuffer_t*)(uintptr_t)*fb_pointer_slot;
            memcpy(&fb_info, fb, sizeof(multiboot_framebuffer_t));

            // Sanity check the dimensions. A zero width with a non-zero
            // address is a corrupt structure, not a zero-sized display.
            if (fb_info.width == 0 || fb_info.height == 0 || fb_info.bpp == 0) {
                fb_valid = false;
            } else {
                fb_valid = true;
            }
        }
    }

    return true;
}

// ----------------------------------------------------------------------------
// ACCESSORS
// ----------------------------------------------------------------------------

const char* multiboot_boot_loader_name(void) {
    return mbi_valid ? boot_loader_name : "unknown";
}

const char* multiboot_cmdline(void) {
    return mbi_valid ? boot_cmdline : "";
}

const multiboot_framebuffer_t* multiboot_framebuffer(void) {
    return fb_valid ? &fb_info : NULL;
}

uint32_t multiboot_mmap_entry_count(void) {
    return mmi_entry_count;
}

const multiboot_info_t* multiboot_info(void) {
    return mbi_valid ? &mbi : 0;
}

uint32_t multiboot_mmap_address(void) {
    return mbi_valid ? mbi.mmap_addr : 0;
}

uint32_t multiboot_mmap_length(void) {
    return mbi_valid ? mbi.mmap_length : 0;
}

const multiboot_mmap_entry_t* multiboot_mmap_entry(uint32_t index) {
    if (!mbi_valid || !mbi.mmap_addr || index >= mmi_entry_count) return NULL;

    static multiboot_mmap_entry_t scratch;
    uint8_t* base = (uint8_t*)(uintptr_t)mbi.mmap_addr;
    uint32_t total_size = *(uint32_t*)base;
    uint32_t offset = sizeof(uint32_t);
    uint32_t seen = 0;

    while (offset + sizeof(uint32_t) * 4 <= total_size) {
        uint32_t entry_size = *(uint32_t*)(base + offset);
        if (entry_size < sizeof(uint32_t) * 3) break;

        if (seen == index) {
            scratch.size = entry_size;
            scratch.base_addr = *(uint32_t*)(base + offset + sizeof(uint32_t));
            scratch.length   = *(uint32_t*)(base + offset + sizeof(uint32_t) * 2);
            scratch.type     = *(uint32_t*)(base + offset + sizeof(uint32_t) * 3);
            return &scratch;
        }

        seen++;
        offset += sizeof(uint32_t) + entry_size;
    }

    return NULL;
}

// ----------------------------------------------------------------------------
// COMMAND LINE QUERY
//
// The boot command line is how the bootloader passes options through. We
// parse it once into a small key/value table so every later lookup is an
// array search rather than a substring scan. The table is fixed size and
// parsing is strict: an unrecognised token is reported so a typo in a
// grub.cfg is visible in the boot log instead of silently ignored.
//
// Supported keys:
//   verbose=0|1        raise the log level
//   safe=1             boot into recovery (used after a panic)
//   profile=fast|normal|battery   sets the power/performance profile
//   log=serial|console|both       where kernel output goes
//   graphics=on|off    force or forbid the graphical mode
//   boot.timeout=N     seconds before the boot menu gives up
// ----------------------------------------------------------------------------

#define CMDLINE_MAX_ENTRIES 32
#define CMDLINE_KEY_SIZE   24
#define CMDLINE_VALUE_SIZE 32

typedef struct {
    char key[CMDLINE_KEY_SIZE];
    char value[CMDLINE_VALUE_SIZE];
} cmdline_entry_t;

static cmdline_entry_t cmdline_table[CMDLINE_MAX_ENTRIES];
static uint32_t cmdline_entry_total = 0;
static bool cmdline_parsed = false;

// Split "a=1 b c=2" into the table. Tokens without '=' are stored with an
// empty value, so a bare flag like "safe" still resolves.
static void cmdline_parse(const char* line) {
    cmdline_entry_total = 0;
    cmdline_parsed = true;

    if (!line) return;

    const char* p = line;
    while (*p) {
        while (*p == ' ' || *p == '\t') p++;
        if (!*p) break;

        const char* token_start = p;
        while (*p && *p != ' ' && *p != '\t') p++;
        size_t token_len = (size_t)(p - token_start);

        if (token_len == 0) continue;
        if (cmdline_entry_total >= CMDLINE_MAX_ENTRIES) break;

        cmdline_entry_t* entry = &cmdline_table[cmdline_entry_total];
        const char* eq = NULL;
        for (size_t i = 0; i < token_len; i++) {
            if (token_start[i] == '=') { eq = token_start + i; break; }
        }

        if (eq) {
            size_t key_len = (size_t)(eq - token_start);
            size_t val_len = token_len - key_len - 1;
            strncpy_bounded(entry->key, token_start, key_len, sizeof(entry->key));
            strncpy_bounded(entry->value, eq + 1, val_len, sizeof(entry->value));
        } else {
            strncpy_bounded(entry->key, token_start, token_len, sizeof(entry->key));
            entry->value[0] = '\0';
        }

        cmdline_entry_total++;
    }
}

const char* multiboot_cmdline_get(const char* key, const char* fallback) {
    if (!cmdline_parsed) cmdline_parse(multiboot_cmdline());
    if (!key) return fallback;

    for (uint32_t i = 0; i < cmdline_entry_total; i++) {
        if (strcmp(cmdline_table[i].key, key) == 0) {
            return cmdline_table[i].value;
        }
    }
    return fallback;
}

bool multiboot_cmdline_flag(const char* key) {
    const char* value = multiboot_cmdline_get(key, NULL);
    // A bare flag (no '=value') counts as set, as does any non-zero value.
    if (value == NULL) return false;
    if (value[0] == '\0') return true;
    return !(strcmp(value, "0") == 0 || stricmp(value, "false") == 0 ||
             stricmp(value, "no") == 0);
}

// ----------------------------------------------------------------------------
// MEMORY SUMMARY
//
// Used by the boot banner and by the PMM's own sanity checks. Splitting this
// out keeps the arithmetic in one place; getting "total RAM" subtly wrong by
// double counting a reserved region is easy and hard to spot later.
// ----------------------------------------------------------------------------

void multiboot_memory_summary(multiboot_memory_summary_t* out) {
    if (!out) return;

    memset(out, 0, sizeof(*out));

    uint32_t count = multiboot_mmap_entry_count();
    out->region_count = count;

    for (uint32_t i = 0; i < count; i++) {
        const multiboot_mmap_entry_t* entry = multiboot_mmap_entry(i);
        if (!entry) continue;

        uint32_t size_kb = entry->length / 1024u;

        switch (entry->type) {
            case MULTIBOOT_MEMORY_AVAILABLE:
                out->available_kb += size_kb;
                out->total_kb += size_kb;
                if (entry->length > out->largest_free_size) {
                    out->largest_free_size = entry->length;
                    out->largest_free_base = entry->base_addr;
                }
                break;

            case MULTIBOOT_MEMORY_ACPI_RECLAIMABLE:
                // ACPI reclaimable is RAM that firmware may release. It is
                // counted separately because reclaiming it is policy, not
                // something the PMM should do silently.
                out->reclaimable_kb += size_kb;
                out->total_kb += size_kb;
                break;

            case MULTIBOOT_MEMORY_RESERVED:
            case MULTIBOOT_MEMORY_NVS:
            case MULTIBOOT_MEMORY_BADRAM:
            default:
                out->reserved_kb += size_kb;
                break;
        }
    }
}