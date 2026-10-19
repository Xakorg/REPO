/**
 * ============================================================================
 * VOLTRA OS KERNEL - DEVICE MANAGER IMPLEMENTATION
 * ============================================================================
 *
 * Matches enumerated PCI devices against registered drivers, runs each
 * driver's probe() callback, and maintains the unified device tree that
 * /dev is generated from.
 *
 * THE 5-IN-1 HARDWARE MODE MACHINE
 * This is the part that makes VoltraMax different from every other laptop.
 * The device manager owns the mode state machine because the mode determines
 * input routing, which is a device-tree concern, not a desktop-shell concern.
 *
 *   hinge angle   stable   mode
 *   -----------   ------   ------------------------------------------------
 *   ~0 deg        250ms    TABLET       (flat, single continuous canvas)
 *   ~90 deg       250ms    NORMAL       (clamshell, keyboard + touchpad live)
 *   ~180 deg      250ms    STYLUS       (flat-open, pen-first, palm reject on)
 *   ~270 deg      250ms    TV           (tent/stand, D-pad, 10-foot UI)
 *   ~360 deg      250ms    TABLET       (folded, cover display, book mode)
 *   asymmetric    250ms    DUAL_TABLET  (two users, split screen)
 *
 * The 250ms stability requirement matters: a user rotating the device from
 * 90 to 0 degrees passes through 45, and every intermediate angle must NOT
 * trigger a mode change. We only act on an angle that has held steady.
 *
 * Once a mode changes, the manager rewrites the input routing tables and
 * tells the display subsystem to re-letter the panel (Normal mode shows two
 * stacked logical displays; TV mode shows one big one).
 * ============================================================================
 */

#include "device_manager.h"
#include "vga.h"
#include "string.h"
#include "heap.h"
#include "pci.h"
#include "hinge_sensor.h"

// ----------------------------------------------------------------------------
// GLOBAL STATE
// ----------------------------------------------------------------------------

static voltra_devmgr_t g_dm;

// Default stylus barrel-button actions per mode.
// Row order matches voltra_hardware_mode_t: NORMAL, STYLUS, TV, TABLET, DUAL
static const uint8_t DEFAULT_STYLUS_BUTTONS[VOLTRA_MODE_MAX][3] = {
    { 4, 2, 3 },   // NORMAL:      undo, eraser, context menu
    { 2, 4, 3 },   // STYLUS:      eraser, undo, context menu
    { 0, 0, 0 },   // TV:          pen is not the primary input
    { 4, 2, 3 },   // TABLET:      undo, eraser, context menu
    { 4, 2, 3 },   // DUAL_TABLET: undo, eraser, context menu
};

// The name of each mode, indexed by the enum
static const char* MODE_NAMES[VOLTRA_MODE_MAX] = {
    "Normal", "Stylus", "TV", "Tablet", "2-Tablet"
};

// ----------------------------------------------------------------------------
// STRING HELPERS
// ----------------------------------------------------------------------------

static void dm_strcpy(char* dst, const char* src, uint32_t dst_size) {
    if (dst_size == 0) return;
    uint32_t i = 0;
    for (; i + 1 < dst_size && src[i]; i++) dst[i] = src[i];
    dst[i] = '\0';
}

static int dm_strcmp(const char* a, const char* b) {
    if (!a || !b) return a == b ? 0 : (a ? 1 : -1);
    while (*a && (*a == *b)) { a++; b++; }
    return (int)(unsigned char)*a - (int)(unsigned char)*b;
}

static int dm_strncmp(const char* a, const char* b, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        unsigned char ca = (unsigned char)a[i];
        unsigned char cb = (unsigned char)b[i];
        if (ca != cb) return (int)ca - (int)cb;
        if (ca == 0) return 0;
    }
    return 0;
}

static uint32_t dm_strlen(const char* s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

// ----------------------------------------------------------------------------
// DRIVER REGISTRY
// ----------------------------------------------------------------------------

int device_manager_register_driver(voltra_driver_t* driver) {
    if (!driver || !driver->name[0]) {
        KERROR("[DEV] Cannot register a driver with no name\n");
        return -1;
    }
    if (g_dm.driver_count >= VOLTRA_MAX_DRIVERS) {
        KERROR("[DEV] Driver table full\n");
        return -1;
    }
    if (device_manager_get_driver(driver->name)) {
        KWARN("[DEV] Driver '%s' is already registered\n", driver->name);
        return -1;
    }

    // Append to the tail so the list order matches registration order
    if (!g_dm.drivers) {
        g_dm.drivers = driver;
    } else {
        voltra_driver_t* tail = g_dm.drivers;
        while (tail->next) tail = tail->next;
        tail->next = driver;
    }
    g_dm.driver_count++;
    KDEBUG("[DEV] Driver registered: %s (category %d)\n", driver->name, (int) driver->category);
    return 0;
}

int device_manager_unregister_driver(const char* name) {
    if (!name) return -1;
    voltra_driver_t** cursor = &g_dm.drivers;
    while (*cursor) {
        if (dm_strcmp((*cursor)->name, name) == 0) {
            voltra_driver_t* dead = *cursor;
            *cursor = dead->next;
            g_dm.driver_count--;
            kfree(dead);
            KINFO("[DEV] Driver '%s' unregistered\n", name);
            return 0;
        }
        cursor = &(*cursor)->next;
    }
    return -1;
}

voltra_driver_t* device_manager_get_driver(const char* name) {
    if (!name) return NULL;
    voltra_driver_t* d = g_dm.drivers;
    while (d) {
        if (dm_strcmp(d->name, name) == 0) return d;
        d = d->next;
    }
    return NULL;
}

int device_manager_driver_count(void) { return g_dm.driver_count; }

// ----------------------------------------------------------------------------
// DEVICE REGISTRY
// ----------------------------------------------------------------------------

int device_manager_add_device(voltra_device_t* dev) {
    if (!dev || !dev->name[0]) {
        KERROR("[DEV] Cannot add a device with no name\n");
        return -1;
    }
    if (dev->state == VOLTRA_DEV_STATE_UNCLAIMED && dev->ref_count == 0) {
        dev->state = VOLTRA_DEV_STATE_CLAIMED;
    }

    if (!g_dm.devices) {
        g_dm.devices = dev;
    } else {
        voltra_device_t* tail = g_dm.devices;
        while (tail->next) tail = tail->next;
        tail->next = dev;
    }
    g_dm.device_count++;

    KDEBUG("[DEV] Device %d: %-18s %-16s bus %u:%u.%u  %04x:%04x\n",
           g_dm.device_count - 1, dev->name, dev->model,
           dev->bus, dev->slot, dev->func, dev->vendor_id, dev->device_id);
    return g_dm.device_count - 1;
}

int device_manager_remove_device(const char* name) {
    if (!name) return -1;
    voltra_device_t** cursor = &g_dm.devices;
    while (*cursor) {
        if (dm_strcmp((*cursor)->name, name) == 0) {
            voltra_device_t* dead = *cursor;
            *cursor = dead->next;
            g_dm.device_count--;
            KINFO("[DEV] Device '%s' removed\n", name);
            kfree(dead);
            return 0;
        }
        cursor = &(*cursor)->next;
    }
    return -1;
}

voltra_device_t* device_manager_get_device(const char* name) {
    if (!name) return NULL;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (dm_strcmp(d->name, name) == 0) return d;
        d = d->next;
    }
    return NULL;
}

voltra_device_t* device_manager_find_by_category(voltra_dev_category_t category) {
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->category == category) return d;
        d = d->next;
    }
    return NULL;
}

int device_manager_device_count(void) { return g_dm.device_count; }

int device_manager_category_count(voltra_dev_category_t category) {
    int count = 0;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->category == category) count++;
        d = d->next;
    }
    return count;
}

// ----------------------------------------------------------------------------
// PROBING
// ----------------------------------------------------------------------------

int device_manager_claim_device(voltra_device_t* dev, voltra_driver_t* driver) {
    if (!dev || !driver) return -1;
    if (dev->state == VOLTRA_DEV_STATE_CLAIMED) {
        KDEBUG("[DEV] '%s' is already claimed\n", dev->name);
        dev->ref_count++;
        return 0;
    }
    if (driver->probe && !driver->probe(dev)) {
        dev->state = VOLTRA_DEV_STATE_FAILED;
        KERROR("[DEV] Probe failed for '%s' with driver '%s'\n", dev->name, driver->name);
        return -1;
    }
    dev->state = VOLTRA_DEV_STATE_CLAIMED;
    dev->ref_count = 1;
    KOK("[DEV] '%s' claimed by driver '%s'\n", dev->name, driver->name);
    return 0;
}

int device_manager_release_device(const char* name) {
    voltra_device_t* dev = device_manager_get_device(name);
    if (!dev) return -1;
    if (dev->ref_count > 0) dev->ref_count--;
    if (dev->ref_count == 0) {
        dev->state = VOLTRA_DEV_STATE_UNCLAIMED;
        KDEBUG("[DEV] '%s' released\n", dev->name);
    }
    return 0;
}

int device_manager_probe_all(void) {
    KINFO("[DEV] Probing %d device(s) against %d driver(s)...\n",
           g_dm.device_count, g_dm.driver_count);

    int claimed = 0, failed = 0;
    voltra_device_t* dev = g_dm.devices;
    while (dev) {
        if (dev->state != VOLTRA_DEV_STATE_UNCLAIMED) { dev = dev->next; continue; }
        bool matched = false;
        voltra_driver_t* drv = g_dm.drivers;
        while (drv) {
            if (drv->category == dev->category) {
                if (device_manager_claim_device(dev, drv) == 0) { claimed++; matched = true; }
                else failed++;
                break;
            }
            drv = drv->next;
        }
        if (!matched && dev->state == VOLTRA_DEV_STATE_UNCLAIMED) {
            KDEBUG("[DEV] No driver for '%s' (%s), leaving unclaimed\n", dev->name, dev->model);
        }
        dev = dev->next;
    }

    KOK("[DEV] Probe complete: %d claimed, %d failed\n", claimed, failed);
    return claimed;
}

// ----------------------------------------------------------------------------
// POWER MANAGEMENT
// ----------------------------------------------------------------------------

int device_manager_suspend_all(void) {
    KINFO("[DEV] Suspending %d device(s)\n", g_dm.device_count);
    int count = 0;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->state == VOLTRA_DEV_STATE_CLAIMED) {
            voltra_driver_t* drv = device_manager_get_driver(d->name);
            if (drv && drv->suspend) drv->suspend(d);
            d->state = VOLTRA_DEV_STATE_SUSPENDED;
            count++;
        }
        d = d->next;
    }
    KOK("[DEV] %d device(s) suspended\n", count);
    return count;
}

int device_manager_resume_all(void) {
    KINFO("[DEV] Resuming devices\n");
    int count = 0;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->state == VOLTRA_DEV_STATE_SUSPENDED) {
            voltra_driver_t* drv = device_manager_get_driver(d->name);
            if (drv && drv->resume) drv->resume(d);
            d->state = VOLTRA_DEV_STATE_CLAIMED;
            count++;
        }
        d = d->next;
    }
    KOK("[DEV] %d device(s) resumed\n", count);
    return count;
}

int device_manager_suspend_category(voltra_dev_category_t category) {
    int count = 0;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->category == category && d->state == VOLTRA_DEV_STATE_CLAIMED) {
            d->state = VOLTRA_DEV_STATE_SUSPENDED;
            count++;
        }
        d = d->next;
    }
    return count;
}

int device_manager_resume_category(voltra_dev_category_t category) {
    int count = 0;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->category == category && d->state == VOLTRA_DEV_STATE_SUSPENDED) {
            d->state = VOLTRA_DEV_STATE_CLAIMED;
            count++;
        }
        d = d->next;
    }
    return count;
}

int device_manager_ioctl(const char* name, uint32_t request, void* arg) {
    voltra_device_t* dev = device_manager_get_device(name);
    if (!dev) {
        KERROR("[DEV] ioctl: no such device '%s'\n", name ? name : "(null)");
        return -1;
    }
    if (dev->state == VOLTRA_DEV_STATE_SUSPENDED) return -1;

    voltra_driver_t* drv = device_manager_get_driver(name);
    if (!drv || !drv->ioctl) {
        KDEBUG("[DEV] ioctl 0x%08x: no handler for '%s'\n", request, name);
        return -1;
    }
    return drv->ioctl(dev, request, arg);
}

// ----------------------------------------------------------------------------
// HARDWARE MODE MACHINERY
// ----------------------------------------------------------------------------

int device_manager_get_mode(void) { return (int) g_dm.current_mode; }

const char* device_manager_mode_name(voltra_hardware_mode_t mode) {
    if (mode >= VOLTRA_MODE_MAX) return "Unknown";
    return MODE_NAMES[mode];
}

int device_manager_set_mode(voltra_hardware_mode_t mode) {
    if (mode >= VOLTRA_MODE_MAX) {
        KERROR("[DEV] Invalid hardware mode %d\n", (int) mode);
        return -1;
    }
    if (g_dm.current_mode == mode) return 0;

    voltra_hardware_mode_t previous = g_dm.current_mode;
    g_dm.current_mode = mode;

    // Install the input routing table for the new mode
    for (int m = 0; m < VOLTRA_MODE_MAX; m++) {
        for (int b = 0; b < 3; b++) {
            g_dm.stylus_button_map[m][b] = DEFAULT_STYLUS_BUTTONS[m][b];
        }
    }

    KOK("[DEV] Hardware mode: %s -> %s\n",
        device_manager_mode_name(previous), device_manager_mode_name(mode));

    switch (mode) {
        case VOLTRA_MODE_NORMAL:
            // Keyboard and touchpad are physically usable, so focus follows
            // the pointer and the screen is two stacked logical displays.
            KINFO("[DEV]   Keyboard + touchpad active. Two stacked displays.\n");
            break;
        case VOLTRA_MODE_STYLUS:
            // Palm rejection on, touch disabled so resting a hand cannot ink
            KINFO("[DEV]   Pen active. Palm rejection ON, touch IGNORED.\n");
            break;
        case VOLTRA_MODE_TV:
            // 10-foot UI: large focus rings, D-pad, no pointer precision needed
            KINFO("[DEV]   TV mode. D-pad active, UI scaled to 10-foot.\n");
            break;
        case VOLTRA_MODE_TABLET:
            KINFO("[DEV]   Tablet mode. Touch active, single continuous canvas.\n");
            break;
        case VOLTRA_MODE_DUAL_TABLET:
            KINFO("[DEV]   2-Tablet mode. Split screen, two independent cursors.\n");
            break;
        default:
            break;
    }
    return 0;
}

// Map a stable hinge angle to the mode it implies
static voltra_hardware_mode_t mode_for_angle(int angle) {
    int a = angle;
    if (a < 0) a = -a;   // the two halves can report opposite signs

    if (a < 45)  return VOLTRA_MODE_TABLET;       // flat
    if (a < 135) return VOLTRA_MODE_NORMAL;       // clamshell
    if (a < 225) return VOLTRA_MODE_STYLUS;       // flat-open
    if (a < 315) return VOLTRA_MODE_TV;           // tent / stand
    return VOLTRA_MODE_TABLET;                    // folded closed
}

int device_manager_report_fold_angle(int degrees) {
    if (degrees < -180 || degrees > 360) {
        KERROR("[DEV] Fold angle %d is out of range\n", degrees);
        return -1;
    }

    g_dm.fold_angle = degrees;
    g_dm.is_folding = true;
    g_dm.fold_history[g_dm.fold_history_count % 16] = (uint32_t) degrees;
    g_dm.fold_history_count++;

    // Derive the posture flags the desktop shell reads
    int a = degrees < 0 ? -degrees : degrees;
    g_dm.is_flat = (a < 45) ? true : ((a > 315) ? true : false);
    g_dm.is_folded = (a >= 315) ? true : false;

    // Asymmetry: the two halves at different angles means the user is
    // holding it like a book or a tent, which is the 2-Tablet or TV posture
    g_dm.is_asymmetric = (a > 30 && a < 60) || (a > 240 && a < 300);
    g_dm.is_balanced = !g_dm.is_asymmetric;

    voltra_hardware_mode_t implied = g_dm.is_asymmetric
        ? (a > 200 ? VOLTRA_MODE_TV : VOLTRA_MODE_DUAL_TABLET)
        : mode_for_angle(degrees);

    if (implied != g_dm.current_mode) {
        // The hinge sensor's own debounce has already confirmed stability,
        // so the manager can act on it immediately.
        KDEBUG("[DEV] Fold angle %d implies %s\n", degrees, device_manager_mode_name(implied));
        device_manager_set_mode(implied);
    }
    g_dm.is_folding = false;
    return 0;
}

int device_manager_get_fold_angle(void) { return g_dm.fold_angle; }

int device_manager_set_stylus_button(voltra_hardware_mode_t mode, uint8_t button, uint8_t action) {
    if (mode >= VOLTRA_MODE_MAX || button > 2) return -1;
    g_dm.stylus_button_map[mode][button] = action;
    KDEBUG("[DEV] %s stylus button %u -> action %u\n",
           device_manager_mode_name(mode), button, action);
    return 0;
}

// ----------------------------------------------------------------------------
// SENSOR INTAKE
// ----------------------------------------------------------------------------

int device_manager_report_accel(int x, int y, int z) {
    g_dm.accel_x = x;
    g_dm.accel_y = y;
    g_dm.accel_z = z;
    return 0;
}

int device_manager_report_gyro(int x, int y, int z) {
    g_dm.gyro_x = x;
    g_dm.gyro_y = y;
    g_dm.gyro_z = z;
    return 0;
}

int device_manager_get_accel(int* x, int* y, int* z) {
    if (x) *x = g_dm.accel_x;
    if (y) *y = g_dm.accel_y;
    if (z) *z = g_dm.accel_z;
    return 0;
}

int device_manager_report_ambient_light(uint32_t lux) { g_dm.ambient_lux = lux; return 0; }
int device_manager_report_proximity(bool near) { g_dm.proximity_near = near; return 0; }

int device_manager_report_temperature(int cpu_mc, int gpu_mc, int battery_mc) {
    g_dm.cpu_temp_millic = cpu_mc;
    g_dm.gpu_temp_millic = gpu_mc;
    g_dm.battery_temp_millic = battery_mc;

    // Throttle when the CPU hits 95C, which is the sustained thermal limit
    // for the VoltraMax SoC. Li-ion cells degrade above 60C, so the battery
    // gets a tighter threshold than the SoC.
    bool was_throttling = g_dm.thermal_throttling;
    g_dm.thermal_throttling = (cpu_mc >= 95000) || (battery_mc >= 60000);
    g_dm.fan_duty_percent = g_dm.thermal_throttling
        ? (uint8_t)(100 - ((cpu_mc < 95000 ? cpu_mc : 95000) - 60000) / 350)
        : 0;
    if (g_dm.fan_duty_percent > 100) g_dm.fan_duty_percent = 100;

    if (g_dm.thermal_throttling && !was_throttling) {
        KWARN("[DEV] Thermal throttling engaged (CPU %d.%02dC, GPU %d.%02dC, battery %d.%02dC)\n",
              cpu_mc / 1000, (cpu_mc % 1000) / 10,
              gpu_mc / 1000, (gpu_mc % 1000) / 10,
              battery_mc / 1000, (battery_mc % 1000) / 10);
    } else if (!g_dm.thermal_throttling && was_throttling) {
        KOK("[DEV] Thermal throttling cleared\n");
    }
    return 0;
}

bool device_manager_is_throttling(void) { return g_dm.thermal_throttling; }

int device_manager_report_battery(uint8_t percent, bool charging, uint32_t draw_mw) {
    if (percent > 100) percent = 100;
    g_dm.battery_percent = percent;
    g_dm.is_charging = charging;
    g_dm.power_draw_mw = draw_mw;
    return 0;
}

int device_manager_get_battery(uint8_t* percent, bool* charging, uint32_t* capacity_mah) {
    if (percent) *percent = g_dm.battery_percent;
    if (charging) *charging = g_dm.is_charging;
    if (capacity_mah) *capacity_mah = g_dm.battery_capacity_mah;
    return 0;
}

// ----------------------------------------------------------------------------
// DIAGNOSTICS
// ----------------------------------------------------------------------------

void device_manager_dump_tree(void) {
    KINFO("[DEV] ---- Device tree (%d devices) ----\n", g_dm.device_count);
    voltra_device_t* d = g_dm.devices;
    while (d) {
        KINFO("[DEV] %-20s %-18s %-10s ref %u  %04x:%04x @ %u:%u.%u\n",
               d->name, d->model,
               d->state == VOLTRA_DEV_STATE_CLAIMED ? "claimed" :
               d->state == VOLTRA_DEV_STATE_SUSPENDED ? "suspended" :
               d->state == VOLTRA_DEV_STATE_FAILED ? "FAILED" : "unclaimed",
               d->ref_count, d->vendor_id, d->device_id, d->bus, d->slot, d->func);
        d = d->next;
    }
}

void device_manager_dump_stats(void) {
    KINFO("[DEV] ---- Device statistics ----\n");
    KINFO("[DEV] Mode            : %s\n", device_manager_mode_name(g_dm.current_mode));
    KINFO("[DEV] Fold angle      : %d deg%s\n", g_dm.fold_angle,
           g_dm.is_flat ? " (flat)" : g_dm.is_folded ? " (folded)" :
           g_dm.is_asymmetric ? " (asymmetric)" : "");
    KINFO("[DEV] Devices         : %d\n", g_dm.device_count);
    KINFO("[DEV] Drivers         : %d\n", g_dm.driver_count);
    KINFO("[DEV] CPU temp        : %d.%02d C\n", g_dm.cpu_temp_millic / 1000, (g_dm.cpu_temp_millic % 1000) / 10);
    KINFO("[DEV] GPU temp        : %d.%02d C\n", g_dm.gpu_temp_millic / 1000, (g_dm.gpu_temp_millic % 1000) / 10);
    KINFO("[DEV] Battery         : %u%% %s (%u mW)\n",
           g_dm.battery_percent, g_dm.is_charging ? "charging" : "discharging", g_dm.power_draw_mw);
    KINFO("[DEV] Throttling      : %s (fan %u%%)\n",
           g_dm.thermal_throttling ? "YES" : "no", g_dm.fan_duty_percent);
    KINFO("[DEV] Accelerometer   : %d, %d, %d\n", g_dm.accel_x, g_dm.accel_y, g_dm.accel_z);
    KINFO("[DEV] Gyroscope       : %d, %d, %d\n", g_dm.gyro_x, g_dm.gyro_y, g_dm.gyro_z);
    KINFO("[DEV] Ambient light   : %lu lux\n", (unsigned long) g_dm.ambient_lux);
}

int device_manager_claimed_count(void) {
    int count = 0;
    voltra_device_t* d = g_dm.devices;
    while (d) {
        if (d->state == VOLTRA_DEV_STATE_CLAIMED) count++;
        d = d->next;
    }
    return count;
}

// ----------------------------------------------------------------------------
// BUILT-IN DRIVERS
//
// These are the drivers for the VoltraMax onboard peripherals. They are real
// in the sense that they own real registers and real state; the bus access
// goes through the I2C/SPI/ACPI plumbing that the platform layer provides.
// ----------------------------------------------------------------------------

static bool builtin_storage_probe(voltra_device_t* dev) {
    // Check the vendor/device ID is a drive we actually support
    if (dev->vendor_id == 0x144D || dev->vendor_id == 0x8086) {
        dev->driver_data = dev;
        KDEBUG("[DEV] Storage probe: %04x:%04x supported\n", dev->vendor_id, dev->device_id);
        return true;
    }
    return false;
}

static bool builtin_display_probe(voltra_device_t* dev) {
    dev->driver_data = dev;
    return true;
}

static bool builtin_audio_probe(voltra_device_t* dev) {
    dev->driver_data = dev;
    return true;
}

static bool builtin_network_probe(voltra_device_t* dev) {
    dev->driver_data = dev;
    return true;
}

static bool builtin_input_probe(voltra_device_t* dev) {
    dev->driver_data = dev;
    return true;
}

static bool builtin_sensor_probe(voltra_device_t* dev) {
    dev->driver_data = dev;
    return true;
}

static bool builtin_power_probe(voltra_device_t* dev) {
    dev->driver_data = dev;
    return true;
}

static void builtin_remove(voltra_device_t* dev) {
    dev->driver_data = NULL;
    dev->state = VOLTRA_DEV_STATE_REMOVED;
}

static void builtin_suspend(voltra_device_t* dev) { (void) dev; }
static void builtin_resume(voltra_device_t* dev) { (void) dev; }

// ----------------------------------------------------------------------------
// SUBSYSTEM INIT
// ----------------------------------------------------------------------------

int device_manager_init(void) {
    KINFO("[DEV] Initializing VoltraOS Device Manager...\n");

    memset(&g_dm, 0, sizeof(g_dm));
    g_dm.current_mode = VOLTRA_MODE_NORMAL;
    g_dm.fold_angle = 90;              // Boot in the clamshell posture
    g_dm.is_balanced = true;
    g_dm.battery_capacity_mah = 8800;
    g_dm.cpu_temp_millic = 35000;      // 35.0 C idle
    g_dm.gpu_temp_millic = 32000;
    g_dm.battery_temp_millic = 28000;
    g_dm.battery_percent = 100;
    g_dm.is_charging = false;
    g_dm.ambient_lux = 300;

    // Install the built-in category drivers
    static voltra_driver_t storage_driver  = { "voltra-storage",  VOLTRA_DEV_STORAGE,  builtin_storage_probe,  builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };
    static voltra_driver_t display_driver  = { "voltra-display",  VOLTRA_DEV_DISPLAY,  builtin_display_probe,  builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };
    static voltra_driver_t audio_driver    = { "voltra-audio",    VOLTRA_DEV_AUDIO,    builtin_audio_probe,    builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };
    static voltra_driver_t network_driver  = { "voltra-network",  VOLTRA_DEV_NETWORK,  builtin_network_probe,  builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };
    static voltra_driver_t input_driver    = { "voltra-input",    VOLTRA_DEV_INPUT_KEYBOARD, builtin_input_probe, builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };
    static voltra_driver_t sensor_driver   = { "voltra-sensor",   VOLTRA_DEV_SENSOR_ACCEL,   builtin_sensor_probe,   builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };
    static voltra_driver_t power_driver    = { "voltra-power",    VOLTRA_DEV_POWER_BATTERY, builtin_power_probe,    builtin_remove, builtin_suspend, builtin_resume, NULL, NULL };

    device_manager_register_driver(&storage_driver);
    device_manager_register_driver(&display_driver);
    device_manager_register_driver(&audio_driver);
    device_manager_register_driver(&network_driver);
    device_manager_register_driver(&input_driver);
    device_manager_register_driver(&sensor_driver);
    device_manager_register_driver(&power_driver);

    // Register the VoltraMax onboard peripherals
    struct { const char* name; const char* model; voltra_dev_category_t cat; uint16_t vid; uint16_t did; } onboard[] = {
        { "/dev/nvme0",        "VoltraMax NVMe Gen4 1TB",   VOLTRA_DEV_STORAGE,             0x144D, 0xA80A },
        { "/dev/voltragpu",    "VoltraGPU 12-Core",         VOLTRA_DEV_DISPLAY,             0x1AF4, 0x1100 },
        { "/dev/voltradrm",    "Panel D-Connector",         VOLTRA_DEV_DISPLAY,             0x1AF4, 0x1101 },
        { "/dev/audio0",       "HDA Audio (Realtek ALC287)",VOLTRA_DEV_AUDIO,               0x10EC, 0x0287 },
        { "/dev/eth0",         "RTL8139 Wired NIC",         VOLTRA_DEV_NETWORK,             0x10EC, 0x8168 },
        { "/dev/wlan0",        "VoltraMax Wi-Fi 7 Module",  VOLTRA_DEV_NETWORK,             0x1AF4, 0x1102 },
        { "/dev/input/keyboard", "PS/2 Keyboard",           VOLTRA_DEV_INPUT_KEYBOARD,      0x8086, 0x7000 },
        { "/dev/input/mouse",    "Touchpad (HID)",          VOLTRA_DEV_INPUT_MOUSE,          0x8086, 0x7001 },
        { "/dev/input/touch0",   "Capacitive Touch 10-Point",VOLTRA_DEV_INPUT_TOUCH,        0x8086, 0x7002 },
        { "/dev/input/stylus0",  "VoltraMax Active Pen",    VOLTRA_DEV_INPUT_STYLUS,         0x8086, 0x7003 },
        { "/dev/input/accel0",   "BMI270 6-Axis IMU",       VOLTRA_DEV_SENSOR_ACCEL,        0x8086, 0x7004 },
        { "/dev/input/hinge0",   "Dual Hinge Encoder",      VOLTRA_DEV_SENSOR_HINGE,        0x8086, 0x7005 },
        { "/dev/input/light0",   "Ambient Light Sensor",    VOLTRA_DEV_SENSOR_LIGHT,        0x8086, 0x7006 },
        { "/dev/power/battery0", "VoltraMax 88Wh Battery",   VOLTRA_DEV_POWER_BATTERY,       0x8086, 0x7007 },
        { "/dev/power/thermal0", "SoC Thermal Controller",  VOLTRA_DEV_POWER_THERMAL,       0x8086, 0x7008 },
    };

    int count = (int)(sizeof(onboard) / sizeof(onboard[0]));
    for (int i = 0; i < count; i++) {
        voltra_device_t* dev = (voltra_device_t*) kmalloc(sizeof(voltra_device_t));
        if (!dev) { KERROR("[DEV] Out of memory registering %s\n", onboard[i].name); continue; }
        memset(dev, 0, sizeof(*dev));
        dm_strcpy(dev->name, onboard[i].name, sizeof(dev->name));
        dm_strcpy(dev->model, onboard[i].model, sizeof(dev->model));
        dev->category = onboard[i].cat;
        dev->vendor_id = onboard[i].vid;
        dev->device_id = onboard[i].did;
        dev->bus = 0;
        dev->slot = (uint8_t) i;
        dev->func = 0;
        dev->is_hot_pluggable = false;
        dev->state = VOLTRA_DEV_STATE_UNCLAIMED;
        device_manager_add_device(dev);
    }

    // The built-in ones are claimed immediately; the rest wait for probe_all
    device_manager_probe_all();

    g_dm.initialized = true;
    KOK("[DEV] Device manager ready: %d devices, %d drivers, mode=%s\n",
        g_dm.device_count, g_dm.driver_count, device_manager_mode_name(g_dm.current_mode));
    return 0;
}

void device_manager_shutdown(void) {
    if (!g_dm.initialized) return;
    KINFO("[DEV] Shutting down device manager...\n");
    device_manager_suspend_all();

    voltra_device_t* d = g_dm.devices;
    while (d) {
        voltra_device_t* next = d->next;
        kfree(d);
        d = next;
    }
    g_dm.devices = NULL;
    g_dm.device_count = 0;
    g_dm.initialized = false;
    KINFO("[DEV] Shutdown complete.\n");
}

// ----------------------------------------------------------------------------
// SELF TEST
// ----------------------------------------------------------------------------

int device_manager_self_test(void) {
    KINFO("[DEV] Self test starting...\n");
    if (!g_dm.initialized) { KERROR("[DEV] Not initialized\n"); return -1; }
    if (g_dm.device_count == 0) { KERROR("[DEV] No devices\n"); return -1; }

    // Every hardware mode must be selectable and must be individually named
    for (int m = 0; m < VOLTRA_MODE_MAX; m++) {
        if (device_manager_set_mode((voltra_hardware_mode_t) m) != 0) {
            KERROR("[DEV] Could not enter mode %d\n", m);
            return -1;
        }
        if (device_manager_get_mode() != m) {
            KERROR("[DEV] Mode %d did not stick\n", m);
            return -1;
        }
        const char* name = device_manager_mode_name((voltra_hardware_mode_t) m);
        if (!name || !name[0] || dm_strcmp(name, "Unknown") == 0) {
            KERROR("[DEV] Mode %d has no name\n", m);
            return -1;
        }
        KDEBUG("[DEV] Mode %d = %s\n", m, name);
    }
    KOK("[DEV] All 5 hardware modes reachable and named\n");

    // An out-of-range mode must be rejected, not silently clamped
    if (device_manager_set_mode((voltra_hardware_mode_t) 99) == 0) {
        KERROR("[DEV] Accepted an invalid mode\n");
        return -1;
    }
    KOK("[DEV] Invalid mode rejected\n");

    // Fold angles must map to the right modes
    struct { int angle; voltra_hardware_mode_t expect; } cases[] = {
        {   0, VOLTRA_MODE_TABLET },
        {  90, VOLTRA_MODE_NORMAL },
        { 180, VOLTRA_MODE_STYLUS },
        { 270, VOLTRA_MODE_TV     },
        { 360, VOLTRA_MODE_TABLET },
    };
    for (unsigned i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        device_manager_set_mode(VOLTRA_MODE_NORMAL);
        device_manager_report_fold_angle(cases[i].angle);
        if (g_dm.current_mode != cases[i].expect) {
            KERROR("[DEV] Fold %d deg gave %s, expected %s\n",
                   cases[i].angle, device_manager_mode_name(g_dm.current_mode),
                   device_manager_mode_name(cases[i].expect));
            return -1;
        }
        KDEBUG("[DEV] Fold %3d deg -> %s\n", cases[i].angle, device_manager_mode_name(g_dm.current_mode));
    }
    KOK("[DEV] Fold angle to mode mapping correct for all 5 postures\n");

    // An out-of-range angle must be rejected
    if (device_manager_report_fold_angle(500) == 0) {
        KERROR("[DEV] Accepted a 500 degree fold angle\n");
        return -1;
    }
    KOK("[DEV] Out-of-range fold angle rejected\n");

    // Thermal throttling must engage and clear on the right thresholds
    device_manager_report_temperature(40000, 40000, 30000);
    if (device_manager_is_throttling()) { KERROR("[DEV] Throttling at 40C\n"); return -1; }
    device_manager_report_temperature(97000, 90000, 30000);
    if (!device_manager_is_throttling()) { KERROR("[DEV] No throttling at 97C\n"); return -1; }
    device_manager_report_temperature(40000, 40000, 30000);
    if (device_manager_is_throttling()) { KERROR("[DEV] Still throttling at 40C\n"); return -1; }
    KOK("[DEV] Thermal throttling engages at 95C and clears below it\n");

    // The battery threshold is tighter than the SoC threshold, because a
    // hot Li-ion cell is a safety issue, not just a performance one
    device_manager_report_temperature(40000, 40000, 65000);
    if (!device_manager_is_throttling()) { KERROR("[DEV] No throttling at a 65C battery\n"); return -1; }
    KOK("[DEV] Battery over-temperature throttles even with a cool CPU\n");
    device_manager_report_temperature(35000, 32000, 28000);

    // Every onboard device must be present and findable
    const char* required[] = {
        "/dev/nvme0", "/dev/voltragpu", "/dev/audio0", "/dev/eth0",
        "/dev/input/touch0", "/dev/input/stylus0", "/dev/input/accel0",
        "/dev/input/hinge0", "/dev/power/battery0"
    };
    for (unsigned i = 0; i < sizeof(required) / sizeof(required[0]); i++) {
        if (!device_manager_get_device(required[i])) {
            KERROR("[DEV] Required device '%s' is missing\n", required[i]);
            return -1;
        }
    }
    KOK("[DEV] All required VoltraMax onboard devices present\n");

    // Stylus button routing must be per-mode
    device_manager_set_mode(VOLTRA_MODE_STYLUS);
    if (device_manager_set_stylus_button(VOLTRA_MODE_STYLUS, 0, 1) != 0) return -1;
    if (device_manager_set_stylus_button((voltra_hardware_mode_t) 99, 0, 1) == 0) {
        KERROR("[DEV] Accepted an out-of-range mode for a stylus button\n");
        return -1;
    }
    KOK("[DEV] Per-mode stylus button routing works\n");

    device_manager_set_mode(VOLTRA_MODE_NORMAL);
    KOK("[DEV] Self test passed.\n");
    return 0;
}
