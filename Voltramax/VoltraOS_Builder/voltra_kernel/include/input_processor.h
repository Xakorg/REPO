/**
 * ============================================================================
 * VOLTRA OS KERNEL - INPUT PROCESSOR
 * ============================================================================
 *
 * Three separate drivers read three separate input devices:
 *   keyboard.c        -> PS/2 keyboard
 *   mouse.c           -> PS/2 + touchpad
 *   touch_controller.c -> capacitive digitizer
 *   stylus_driver.c   -> active pen
 *
 * Without a unifying layer, every window manager and every app would need
 * four separate event paths and four different focus models. The input
 * processor merges all four sources into ONE ordered event stream, applies
 * keymap translation, resolves multi-source conflicts (finger vs stylus),
 * and hands the result to the compositor.
 *
 * IT ALSO OWNS THE GLOBAL BINDINGS
 * Win+X launches Xak AI, Super opens the launcher, Ctrl+Alt+T opens a
 * terminal. Those bindings must work no matter which app has focus, so they
 * live here in the kernel rather than in any one app.
 * ============================================================================
 */

#ifndef VOLTRA_INPUT_PROCESSOR_H
#define VOLTRA_INPUT_PROCESSOR_H

#include <stdint.h>
#include <stdbool.h>
#include "touch_controller.h"
#include "stylus_driver.h"

// Unified input event types
typedef enum {
    VOLTRA_INPUT_NONE = 0,
    VOLTRA_INPUT_KEY_DOWN,
    VOLTRA_INPUT_KEY_UP,
    VOLTRA_INPUT_MOUSE_MOVE,
    VOLTRA_INPUT_MOUSE_BUTTON_DOWN,
    VOLTRA_INPUT_MOUSE_BUTTON_UP,
    VOLTRA_INPUT_MOUSE_SCROLL,
    VOLTRA_INPUT_TOUCH_DOWN,
    VOLTRA_INPUT_TOUCH_MOVE,
    VOLTRA_INPUT_TOUCH_UP,
    VOLTRA_INPUT_GESTURE,
    VOLTRA_INPUT_STYLUS_DOWN,
    VOLTRA_INPUT_STYLUS_MOVE,
    VOLTRA_INPUT_STYLUS_UP,
    VOLTRA_INPUT_STYLUS_BUTTON,
    VOLTRA_INPUT_STYLUS_ERASER,
    VOLTRA_INPUT_TEXT
} voltra_input_type_t;

// Event source
typedef enum {
    VOLTRA_SRC_KEYBOARD = 0,
    VOLTRA_SRC_MOUSE,
    VOLTRA_SRC_TOUCH,
    VOLTRA_SRC_STYLUS,
    VOLTRA_SRC_HARDWARE_KEY,
    VOLTRA_SRC_MAX
} voltra_input_source_t;

// The unified event
typedef struct {
    voltra_input_type_t type;
    voltra_input_source_t source;
    uint32_t timestamp_ms;

    // Pointer position (screen pixels)
    int32_t x;
    int32_t y;

    // Keyboard
    uint32_t scancode;
    uint32_t keycode;                 // after keymap translation
    bool ctrl;
    bool shift;
    bool alt;
    bool meta;                        // Super / Windows key
    bool is_repeat;

    // Mouse / touch / stylus
    int32_t delta_x;
    int32_t delta_y;
    int32_t scroll_x;
    int32_t scroll_y;
    uint8_t button;                   // 0=left 1=right 2=middle 3=back 4=forward
    uint16_t pressure;
    int16_t tilt_x;
    int16_t tilt_y;
    uint8_t pointer_id;
    uint8_t tool;

    // Gesture payload
    voltra_gesture_t gesture;
    float scale;
    float rotation;
} voltra_input_event_t;

// A global shortcut binding
typedef struct {
    uint32_t keycode;
    bool ctrl;
    bool shift;
    bool alt;
    bool meta;
    char command[32];                 // "launcher", "xak", "terminal", ...
    bool enabled;
} voltra_binding_t;

// The input processor state
typedef struct {
    bool initialized;

    // Event ring buffer
    voltra_input_event_t queue[64];
    uint8_t queue_head;
    uint8_t queue_count;

    // Source enable flags
    bool keyboard_enabled;
    bool mouse_enabled;
    bool touch_enabled;
    bool stylus_enabled;
    bool hardware_keys_enabled;

    // Global state
    int32_t pointer_x;
    int32_t pointer_y;
    bool pointer_visible;
    uint32_t pointer_speed;           // 1-20
    bool pointer_acceleration;
    bool natural_scrolling;
    bool click_lock;                  // drag without holding the button
    uint32_t double_click_ms;
    uint32_t double_click_distance;
    bool tap_to_click;                // touch as click

    // Modifiers
    bool ctrl_held;
    bool shift_held;
    bool alt_held;
    bool meta_held;

    // Held keys (for key-release tracking)
    uint8_t keys_held[32];
    uint8_t keys_held_count;

    // Global bindings
    voltra_binding_t bindings[24];
    uint8_t binding_count;

    // Statistics
    uint64_t events_processed;
    uint64_t events_dropped;
    uint32_t queue_overflows;
    uint64_t per_source[VOLTRA_SRC_MAX];
} voltra_input_proc_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int input_processor_init(void);
void input_processor_shutdown(void);

// Source control
int input_enable_source(voltra_input_source_t source, bool enabled);
bool input_source_enabled(voltra_input_source_t source);
int input_enable_keyboard(bool enabled);
int input_enable_mouse(bool enabled);
int input_enable_touch(bool enabled);
int input_enable_stylus(bool enabled);

// Event ingestion (called by each driver)
int input_post_key(uint32_t scancode, bool pressed, uint32_t timestamp_ms);
int input_post_mouse_move(int32_t dx, int32_t dy);
int input_post_mouse_button(uint8_t button, bool pressed);
int input_post_mouse_scroll(int32_t sx, int32_t sy);
int input_post_touch(voltra_input_type_t type, uint8_t id, int32_t x, int32_t y, uint16_t pressure);
int input_post_gesture(const voltra_gesture_event_t* gesture);
int input_post_stylus(voltra_input_type_t type, const voltra_stylus_sample_t* sample);
int input_post_text(const char* utf8);

// Event consumption
int input_poll_event(voltra_input_event_t* out);
int input_poll_events(voltra_input_event_t* out, int max_events);
int input_peek_event(voltra_input_event_t* out);
void input_flush(void);
int input_queue_count(void);
bool input_event_available(void);
int input_wait_for_event(voltra_input_event_t* out, uint32_t timeout_ms);

// Pointer state
int32_t input_pointer_x(void);
int32_t input_pointer_y(void);
int input_set_pointer_position(int32_t x, int32_t y);
int input_hide_pointer(void);
int input_show_pointer(void);
bool input_pointer_visible(void);

// Pointer settings
int input_set_pointer_speed(uint32_t speed);
uint32_t input_pointer_speed(void);
int input_enable_natural_scrolling(bool enabled);
bool input_natural_scrolling(void);
int input_enable_click_lock(bool enabled);
int input_enable_tap_to_click(bool enabled);
int input_set_double_click(uint32_t ms, uint32_t distance);

// Modifier tracking
bool input_ctrl_held(void);
bool input_shift_held(void);
bool input_alt_held(void);
bool input_meta_held(void);
int input_keys_held_count(void);
bool input_key_held(uint32_t keycode);

// Global bindings
int input_bind(const char* command, uint32_t keycode, bool ctrl, bool shift, bool alt, bool meta);
int input_unbind(const char* command);
int input_clear_bindings(void);
int input_load_default_bindings(void);
const char* input_lookup_binding(uint32_t keycode, bool ctrl, bool shift, bool alt, bool meta);
int input_binding_count(void);
void input_dump_bindings(void);

// Mouse buttons
#define VOLTRA_MOUSE_LEFT    0
#define VOLTRA_MOUSE_RIGHT   1
#define VOLTRA_MOUSE_MIDDLE  2
#define VOLTRA_MOUSE_BACK    3
#define VOLTRA_MOUSE_FORWARD 4

// Text injection
int input_inject_text(const char* utf8);

// Diagnostics
int input_self_test(void);
void input_dump_stats(void);
uint64_t input_events_processed(void);
uint32_t input_events_dropped(void);

#endif // VOLTRA_INPUT_PROCESSOR_H
