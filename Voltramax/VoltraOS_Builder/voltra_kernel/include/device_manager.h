/**
 * ============================================================================
 * VOLTRA OS KERNEL - DEVICE MANAGER
 * ============================================================================
 *
 * The PCI layer (pci.h) enumerates buses. The device manager is the layer
 * ABOVE it that matches enumerated devices against registered drivers, calls
 * each driver's probe() callback, and maintains a unified view of every
 * device the user space shell can see in /dev.
 *
 * WHY VOLTRA NEEDS ITS OWN DEVICE MANAGER:
 * VoltraMax is a 5-in-1 foldable. The same physical buttons must mean
 * different things depending on the hardware mode (Normal / Stylus / TV /
 * Tablet / 2-Tablet). The device manager owns the input routing table that
 * makes that work, plus the sensor fusion that drives the mode switch.
 *
 * DEVICES MANAGED:
 *   - Storage:    NVMe, AHCI, IDE
 *   - Display:    VoltraGPU, DRM framebuffer
 *   - Audio:      Intel HDA / AC'97
 *   - Network:    RTL8139, Wi-Fi 7 module
 *   - Input:      Keyboard, mouse, touchscreen, stylus, hinge sensor
 *   - Sensors:    Accelerometer, gyroscope, ambient light, proximity
 *   - Power:      Battery, thermal throttling
 * ============================================================================
 */

#ifndef VOLTRA_DEVICE_MANAGER_H
#define VOLTRA_DEVICE_MANAGER_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_MAX_DEVICES     32
#define VOLTRA_MAX_DRIVERS     32
#define VOLTRA_DEVNAME_MAX     32
#define VOLTRA_CLASS_MAX       48

// Device categories
typedef enum {
    VOLTRA_DEV_UNKNOWN = 0,
    VOLTRA_DEV_STORAGE,
    VOLTRA_DEV_DISPLAY,
    VOLTRA_DEV_AUDIO,
    VOLTRA_DEV_NETWORK,
    VOLTRA_DEV_INPUT_KEYBOARD,
    VOLTRA_DEV_INPUT_MOUSE,
    VOLTRA_DEV_INPUT_TOUCH,
    VOLTRA_DEV_INPUT_STYLUS,
    VOLTRA_DEV_SENSOR_ACCEL,
    VOLTRA_DEV_SENSOR_GYRO,
    VOLTRA_DEV_SENSOR_HINGE,
    VOLTRA_DEV_SENSOR_LIGHT,
    VOLTRA_DEV_SENSOR_PROXIMITY,
    VOLTRA_DEV_POWER_BATTERY,
    VOLTRA_DEV_POWER_THERMAL,
    VOLTRA_DEV_BUS_PCI,
    VOLTRA_DEV_BUS_USB,
    VOLTRA_DEV_MAX
} voltra_dev_category_t;

// Device states
typedef enum {
    VOLTRA_DEV_STATE_UNCLAIMED = 0,
    VOLTRA_DEV_STATE_CLAIMED,
    VOLTRA_DEV_STATE_SUSPENDED,
    VOLTRA_DEV_STATE_FAILED,
    VOLTRA_DEV_STATE_REMOVED
} voltra_dev_state_t;

// The 5 hardware modes VoltraMax supports
typedef enum {
    VOLTRA_MODE_NORMAL = 0,     // 90 degree hinge, laptop form
    VOLTRA_MODE_STYLUS,         // 270 degrees, pen-optimized flat
    VOLTRA_MODE_TV,             // 180 degrees, large-screen media
    VOLTRA_MODE_TABLET,         // 0 degrees, fully folded flat
    VOLTRA_MODE_DUAL_TABLET,    // Two users, split screen
    VOLTRA_MODE_MAX
} voltra_hardware_mode_t;

// A registered device
typedef struct voltra_device {
    char name[VOLTRA_DEVNAME_MAX];        // /dev/nvme0, /dev/input/stylus
    char model[64];
    voltra_dev_category_t category;
    voltra_dev_state_t state;

    uint8_t bus;                          // PCI bus number, or 0xFF
    uint8_t slot;
    uint8_t func;
    uint16_t vendor_id;
    uint16_t device_id;

    void* driver_data;                    // Opaque per-driver context
    void* dev_node;                       // /dev entry

    bool is_hot_pluggable;
    bool is_shared;
    uint32_t ref_count;
    struct voltra_device* next;
} voltra_device_t;

// A registered driver
typedef struct voltra_driver {
    char name[VOLTRA_DEVNAME_MAX];
    voltra_dev_category_t category;
    bool (*probe)(voltra_device_t* dev);
    void (*remove)(voltra_device_t* dev);
    void (*suspend)(voltra_device_t* dev);
    void (*resume)(voltra_device_t* dev);
    int (*ioctl)(voltra_device_t* dev, uint32_t request, void* arg);
    struct voltra_driver* next;
} voltra_driver_t;

// The device tree root
typedef struct {
    bool initialized;
    voltra_device_t* devices;
    voltra_driver_t* drivers;
    int device_count;
    int driver_count;

    // Input routing per hardware mode
    voltra_hardware_mode_t current_mode;
    uint8_t stylus_button_map[VOLTRA_MODE_MAX][3];
    uint32_t key_map[VOLTRA_MODE_MAX][8];

    // Hinge / fold state
    int fold_angle;                       // degrees, 0=flat 180=closed 360=folded
    bool is_folding;
    bool is_flat;                         // both hinges at ~0  (tablet posture)
    bool is_folded;                       // both hinges at ~360 (book posture)
    bool is_asymmetric;                   // hinges differ (tent / 2-tablet)
    bool is_balanced;                     // hinges symmetric (clamshell)
    uint32_t fold_history[16];
    uint8_t fold_history_count;

    // Thermal
    int cpu_temp_millic;
    int gpu_temp_millic;
    int battery_temp_millic;
    bool thermal_throttling;
    uint8_t fan_duty_percent;

    // Power
    uint8_t battery_percent;
    bool is_charging;
    uint32_t battery_capacity_mah;
    uint32_t power_draw_mw;

    // Sensors
    int accel_x, accel_y, accel_z;
    int gyro_x, gyro_y, gyro_z;
    uint32_t ambient_lux;
    bool proximity_near;
} voltra_devmgr_t;

// ----------------------------------------------------------------------------
// Subsystem API
// ----------------------------------------------------------------------------

// Initialize the device manager (call after pci_scan_bus)
int device_manager_init(void);
void device_manager_shutdown(void);

// Driver registration
int device_manager_register_driver(voltra_driver_t* driver);
int device_manager_unregister_driver(const char* name);
voltra_driver_t* device_manager_get_driver(const char* name);
int device_manager_driver_count(void);

// Device registration
int device_manager_add_device(voltra_device_t* dev);
int device_manager_remove_device(const char* name);
voltra_device_t* device_manager_get_device(const char* name);
voltra_device_t* device_manager_find_by_category(voltra_dev_category_t category);
int device_manager_device_count(void);
int device_manager_category_count(voltra_dev_category_t category);

// Probe all pending devices against all registered drivers
int device_manager_probe_all(void);
int device_manager_claim_device(voltra_device_t* dev, voltra_driver_t* driver);
int device_manager_release_device(const char* name);

// Power management
int device_manager_suspend_all(void);
int device_manager_resume_all(void);
int device_manager_suspend_category(voltra_dev_category_t category);
int device_manager_resume_category(voltra_dev_category_t category);

// Device ioctl passthrough
int device_manager_ioctl(const char* name, uint32_t request, void* arg);

// ----------------------------------------------------------------------------
// HARDWARE MODE SWITCHING (the 5-in-1 feature)
// ----------------------------------------------------------------------------

int device_manager_get_mode(void);
int device_manager_set_mode(voltra_hardware_mode_t mode);
const char* device_manager_mode_name(voltra_hardware_mode_t mode);

// Feed a new hinge angle reading; the manager auto-detects mode changes
int device_manager_report_fold_angle(int degrees);
int device_manager_get_fold_angle(void);

// Configure what a stylus side button does in a given mode
int device_manager_set_stylus_button(voltra_hardware_mode_t mode, uint8_t button, uint8_t action);

// Report sensor readings (called by the sensor drivers)
int device_manager_report_accel(int x, int y, int z);
int device_manager_report_gyro(int x, int y, int z);
int device_manager_report_ambient_light(uint32_t lux);
int device_manager_report_proximity(bool near);
int device_manager_get_accel(int* x, int* y, int* z);

// Thermal management
int device_manager_report_temperature(int cpu_mc, int gpu_mc, int battery_mc);
bool device_manager_is_throttling(void);

// Power / battery
int device_manager_report_battery(uint8_t percent, bool charging, uint32_t draw_mw);
int device_manager_get_battery(uint8_t* percent, bool* charging, uint32_t* capacity_mah);

// Diagnostics
void device_manager_dump_tree(void);
void device_manager_dump_stats(void);
int device_manager_self_test(void);
int device_manager_claimed_count(void);

#endif // VOLTRA_DEVICE_MANAGER_H
