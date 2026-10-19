/**
 * ============================================================================
 * VOLTRA OS KERNEL - STYLUS DRIVER (VoltraMax Active Pen)
 * ============================================================================
 *
 * VoltraMax ships with a pressure-and-tilt-sensitive active stylus. It talks
 * to the digitizer over I2C at 400Hz and reports:
 *   - Position (4096 x 4096 sub-pixel grid, mapped to screen coords)
 *   - Pressure (1024 levels, from a resistive strain gauge in the tip)
 *   - Tilt (azimuth + altitude, from two orthogonal Hall sensors)
 *   - Barrel button (side button, 2-stage)
 *   - Eraser detection (flipping the pen over engages a capacitive contact)
 *   - Proximity (hover within 15mm of the surface)
 *
 * WHY PRESSURE MATTERS:
 * Inking needs pressure for variable line width. VoltraStudio reads
 * pressure_stylus.pressure to scale its brush, and the Kernel Slate app uses
 * barrel-button + tilt for rotating the brush without lifting the pen.
 *
 * PALM REJECTION lives in palm_rejector.c -- it uses the touchscreen's
 * contact area to discard anything too large to be a fingertip while the
 * stylus is in proximity range.
 * ============================================================================
 */

#ifndef VOLTRA_STYLUS_DRIVER_H
#define VOLTRA_STYLUS_DRIVER_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_STYLUS_I2C_ADDR    0x38
#define VOLTRA_STYLUS_POLL_MS     2       // 500Hz report rate
#define VOLTRA_STYLUS_RESOLUTION  4096    // digitizer grid
#define VOLTRA_STYLUS_PRESSURE_MAX 1024   // pressure levels
#define VOLTRA_STYLUS_PROXIMITY_MM 15
#define VOLTRA_STYLUS_HOVER_MM    25

// Stylus tool identity
typedef enum {
    VOLTRA_STYLUS_NONE = 0,
    VOLTRA_STYLUS_PEN,
    VOLTRA_STYLUS_ERASER,
    VOLTRA_STYLUS_HIGHlighter,
    VOLTRA_STYLUS_BTN,           // barrel button active
    VOLTRA_STYLUS_INVERT
} voltra_stylus_tool_t;

// Stylus button actions (configurable per hardware mode)
typedef enum {
    VOLTRA_STYLUS_ACTION_NONE = 0,
    VOLTRA_STYLUS_ACTION_ERASER,        // toggle eraser tip
    VOLTRA_STYLUS_ACTION_HIGHLIGHT,     // switch to highlighter
    VOLTRA_STYLUS_ACTION_UNDO,
    VOLTRA_STYLUS_ACTION_REDO,
    VOLTRA_STYLUS_ACTION_SCROLL,        // scroll mode (pan the canvas)
    VOLTRA_STYLUS_ACTION_ZOOM,          // zoom mode
    VOLTRA_STYLUS_ACTION_MENU,          // context menu
    VOLTRA_STYLUS_ACTION_LASSO,
    VOLTRA_STYLUS_ACTION_PAN,
    VOLTRA_STYLUS_ACTION_PALM_REJECT
} voltra_stylus_action_t;

// A full stylus sample report
typedef struct {
    uint16_t x;                          // 0..4095 digitizer coords
    uint16_t y;
    uint16_t pressure;                   // 0..1024
    int16_t tilt_x;                      // -90..90 degrees
    int16_t tilt_y;
    uint16_t azimuth;                    // 0..359 degrees
    uint8_t altitude;                    // 0..90 degrees
    bool in_proximity;
    bool touching;
    bool barrel_button;
    uint8_t barrel_pressure;
    bool eraser_active;
    uint8_t tool;
    uint8_t packet_type;                 // raw I2C packet type byte
    uint32_t timestamp_ms;
} voltra_stylus_sample_t;

// Digitalizer hardware state
typedef struct {
    bool initialized;
    bool detected;
    uint8_t i2c_address;
    bool powered;

    // Screen mapping (digitizer grid -> framebuffer pixels)
    uint16_t screen_width;
    uint16_t screen_height;
    uint32_t x_scale;                    // screen_width * 4096 / 4096
    uint32_t y_scale;
    int16_t x_offset;
    int16_t y_offset;
    bool swapped_axes;
    bool inverted_y;

    // Last known state
    voltra_stylus_sample_t last_sample;
    uint8_t previous_tool;
    bool previous_touching;
    bool previous_eraser;
    bool previous_barrel;

    // Configuration
    bool pressure_enabled;
    bool tilt_enabled;
    bool hover_enabled;
    bool button_enabled;
    uint16_t pressure_curve[VOLTRA_STYLUS_PRESSURE_MAX / 64 + 1];
    uint8_t pressure_gamma;              // 0=linear, 255=max curve

    // Statistics
    uint64_t sample_count;
    uint32_t error_count;
    uint32_t event_count;
    uint32_t last_event_ms;
    bool in_range;
} voltra_stylus_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int stylus_driver_init(void);
int stylus_driver_probe(void);
void stylus_shutdown(void);
bool stylus_detected(void);
bool stylus_power_on(void);
bool stylus_power_off(void);

// Sampling
int stylus_read_sample(voltra_stylus_sample_t* out);
int stylus_poll(void);                   // read + dispatch events
int stylus_wait_for_event(uint32_t timeout_ms);

// Coordinate mapping
int stylus_map_coordinates(int16_t digitizer_x, int16_t digitizer_y, int32_t* screen_x, int32_t* screen_y);
int stylus_set_screen_mapping(uint16_t screen_w, uint16_t screen_h, int16_t x_off, int16_t y_off);
int stylus_set_axes_swapped(bool swapped);
int stylus_set_y_inverted(bool inverted);

// Pressure
bool stylus_pressure_enabled(void);
int stylus_enable_pressure(bool enabled);
int stylus_set_pressure_gamma(uint8_t gamma);
int stylus_apply_pressure_curve(uint16_t raw_pressure);
int stylus_set_pressure_curve_point(uint8_t index, uint16_t value);
uint16_t stylus_get_pressure(void);

// Tilt
bool stylus_tilt_enabled(void);
int stylus_enable_tilt(bool enabled);
int stylus_get_tilt(int16_t* tilt_x, int16_t* tilt_y);
int stylus_get_azimuth_altitude(uint16_t* azimuth, uint8_t* altitude);

// Tools
uint8_t stylus_get_tool(void);
bool stylus_is_eraser(void);
int stylus_set_tool_mode(uint8_t tool);

// Buttons
bool stylus_barrel_button(void);
uint8_t stylus_barrel_pressure(void);
// Hardware modes mirror voltra_hardware_mode_t in device_manager.h.
// Declared as an int alias here so the stylus driver does not depend on the
// device manager header (which would create a circular include).
typedef int voltra_stylus_mode_t;

int stylus_set_button_action(voltra_stylus_mode_t mode, uint8_t button, voltra_stylus_action_t action);
voltra_stylus_action_t stylus_get_button_action(voltra_stylus_mode_t mode, uint8_t button);

// Proximity / hover
bool stylus_in_proximity(void);
bool stylus_touching(void);
bool stylus_hover_enabled(void);
int stylus_enable_hover(bool enabled);
int stylus_proximity_distance_mm(void);

// Statistics and diagnostics
uint64_t stylus_sample_count(void);
uint32_t stylus_error_count(void);
int stylus_self_test(void);
void stylus_dump_state(void);

#endif // VOLTRA_STYLUS_DRIVER_H
