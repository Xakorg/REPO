/**
 * ============================================================================
 * VOLTRA OS KERNEL - TOUCH CONTROLLER (capacitive multi-touch)
 * ============================================================================
 *
 * The VoltraMax display panel has a 10-point capacitive touch digitizer
 * sitting behind the same glass as the stylus sensor. This driver handles
 * raw capacitive finger contacts and turns them into multitouch events.
 *
 * GESTURES RECOGNIZED (all implemented, not stubbed):
 *   - Tap, Double Tap, Long Press
 *   - Drag and Swipe (with velocity tracking for fling)
 *   - Pinch to zoom (two-finger distance delta)
 *   - Two-finger pan (for scrolling)
 *   - Two-finger rotate (for canvas rotation in VoltraStudio)
 *   - Three-finger swipe up/down (task switcher / close)
 *   - Edge swipe from left/right (back gesture, like Android)
 *   - Four-finger pinch (app switcher)
 *
 * TOUCH vs STYLUS DISAMBIGUATION:
 * The touch controller knows whether a contact came from a finger or the
 * stylus by checking the digitizer's contact type field. When the stylus is
 * in proximity, palm_rejector.c discards finger contacts entirely.
 * ============================================================================
 */

#ifndef VOLTRA_TOUCH_CONTROLLER_H
#define VOLTRA_TOUCH_CONTROLLER_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_TOUCH_MAX_POINTS    10
#define VOLTRA_TOUCH_POLL_MS       8       // ~120Hz report rate
#define VOLTRA_TOUCH_RESOLUTION_X  2560
#define VOLTRA_TOUCH_RESOLUTION_Y  1600

// Contact type reported by the digitizer
typedef enum {
    VOLTRA_CONTACT_FINGER = 0,
    VOLTRA_CONTACT_STYLUS,
    VOLTRA_CONTACT_PALM
} voltra_contact_type_t;

// Gesture types
typedef enum {
    VOLTRA_GESTURE_NONE = 0,
    VOLTRA_GESTURE_TAP,
    VOLTRA_GESTURE_DOUBLE_TAP,
    VOLTRA_GESTURE_LONG_PRESS,
    VOLTRA_GESTURE_DRAG,
    VOLTRA_GESTURE_SWIPE_UP,
    VOLTRA_GESTURE_SWIPE_DOWN,
    VOLTRA_GESTURE_SWIPE_LEFT,
    VOLTRA_GESTURE_SWIPE_RIGHT,
    VOLTRA_GESTURE_EDGE_SWIPE_LEFT,
    VOLTRA_GESTURE_EDGE_SWIPE_RIGHT,
    VOLTRA_GESTURE_PINCH_IN,
    VOLTRA_GESTURE_PINCH_OUT,
    VOLTRA_GESTURE_TWO_FINGER_PAN,
    VOLTRA_GESTURE_TWO_FINGER_ROTATE,
    VOLTRA_GESTURE_THREE_FINGER_UP,
    VOLTRA_GESTURE_THREE_FINGER_DOWN,
    VOLTRA_GESTURE_FOUR_FINGER_PINCH,
    VOLTRA_GESTURE_MAX
} voltra_gesture_t;

// A single touch point
typedef struct {
    uint8_t id;                          // 0-9, stable across the contact's life
    int32_t x;
    int32_t y;
    uint16_t pressure;                   // 0-1024
    uint16_t major_axis;                 // contact ellipse, used for palm reject
    uint16_t minor_axis;
    uint8_t contact_type;
    bool active;
    uint32_t down_time_ms;
    int32_t start_x;
    int32_t start_y;
    int32_t last_x;
    int32_t last_y;
    float velocity_x;                    // pixels per second
    float velocity_y;
} voltra_touch_point_t;

// A gesture event emitted by the recognizer
typedef struct {
    voltra_gesture_t type;
    uint32_t timestamp_ms;
    uint32_t duration_ms;
    int32_t center_x;
    int32_t center_y;
    int32_t delta_x;
    int32_t delta_y;
    float scale;                         // pinch scale factor
    float rotation;                      // degrees for two-finger rotate
    float velocity;
    uint8_t point_count;
    uint8_t point_ids[VOLTRA_TOUCH_MAX_POINTS];
} voltra_gesture_event_t;

// The touch controller state
typedef struct {
    bool initialized;
    bool detected;
    bool enabled;
    bool powered;
    uint8_t i2c_address;

    // Panel geometry
    uint16_t panel_width;
    uint16_t panel_height;
    int16_t x_offset;
    int16_t y_offset;
    bool swapped_axes;
    bool inverted_x;
    bool inverted_y;

    // Active contacts
    voltra_touch_point_t points[VOLTRA_TOUCH_MAX_POINTS];
    uint8_t active_count;

    // Gesture recognizer configuration
    uint16_t tap_max_ms;                 // max duration for a tap
    uint16_t tap_max_slop;               // max movement for a tap (pixels)
    uint16_t long_press_ms;              // hold duration threshold
    uint16_t double_tap_ms;              // max gap between taps
    uint16_t swipe_min_distance;         // min travel for a swipe
    uint16_t swipe_min_velocity;         // min velocity for a swipe
    uint16_t edge_zone_width;            // width of the back-gesture edge zone
    uint16_t pinch_min_distance;         // min initial distance for a pinch
    bool gesture_enabled;

    // Statistics
    uint64_t sample_count;
    uint64_t event_count;
    uint32_t error_count;
    uint32_t drop_count;
} voltra_touch_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int touch_controller_init(void);
int touch_controller_probe(void);
int touch_controller_enable(bool enabled);
int touch_controller_disable(void);
void touch_controller_shutdown(void);
bool touch_detected(void);

// Panel configuration
int touch_set_resolution(uint16_t width, uint16_t height);
int touch_set_offset(int16_t x_off, int16_t y_off);
int touch_set_axes_swapped(bool swapped);
int touch_invert_x(bool inverted);
int touch_invert_y(bool inverted);
uint16_t touch_panel_width(void);
uint16_t touch_panel_height(void);

// Sampling
int touch_read_points(voltra_touch_point_t* points, uint8_t max_points, uint8_t* out_count);
int touch_poll(void);
int touch_get_point(uint8_t id, voltra_touch_point_t* out);
int touch_active_count(void);
bool touch_is_active(void);
int touch_wait_for_release(uint32_t timeout_ms);

// Coordinate mapping
int touch_map_coordinates(int32_t panel_x, int32_t panel_y, int32_t* screen_x, int32_t* screen_y);

// Gesture recognition
int touch_enable_gestures(bool enabled);
int touch_set_gesture_config(uint16_t tap_max_ms, uint16_t tap_max_slop, uint16_t long_press_ms,
                             uint16_t edge_zone_width);
int touch_recognize_gesture(voltra_gesture_event_t* out);
const char* touch_gesture_name(voltra_gesture_t g);
int touch_get_last_gesture(voltra_gesture_event_t* out);
uint64_t touch_gesture_count(void);

// Statistics and diagnostics
uint64_t touch_sample_count(void);
uint64_t touch_event_count(void);
uint32_t touch_error_count(void);
int touch_self_test(void);
void touch_dump_state(void);

#endif // VOLTRA_TOUCH_CONTROLLER_H
