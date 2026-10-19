/**
 * ============================================================================
 * VOLTRA OS KERNEL - KEYBOARD LAYOUT ENGINE
 * ============================================================================
 *
 * The keyboard driver reports raw PS/2 scancodes (set 1). Those scancodes say
 * nothing about which letter a key produces, because that depends on the
 * user's layout, shift state, and caps lock. This engine holds the layout
 * tables and turns a (scancode, modifiers) pair into a Unicode codepoint.
 *
 * VoltraOS ships layouts for 14 locales. The user picks one in Settings, and
 * the OOBE keyboard test page uses the same engine so what they see during
 * setup is exactly what they get afterwards.
 *
 * SET 1 SCANCODES (the ones that matter)
 *   0x02-0x0B  Number row 1-0, -, =
 *   0x10-0x19  q w e r t y u i o p
 *   0x1E-0x26  a s d f g h j k l
 *   0x2C-0x32  z x c v b n m
 *   0x39      Space
 *   Modifier bits live in byte 0: 0x01 LCTRL, 0x02 LSHIFT, 0x04 ALT, 0x08 RALT
 *   Break bit (0x80) marks a key release.
 * ============================================================================
 */

#ifndef VOLTRA_KEYBOARD_LAYOUT_H
#define VOLTRA_KEYBOARD_LAYOUT_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_MAX_LAYOUTS      16
#define VOLTRA_SCANCODE_COUNT  256

// Supported layouts
typedef enum {
    VOLTRA_LAYOUT_EN_US = 0,
    VOLTRA_LAYOUT_EN_GB,
    VOLTRA_LAYOUT_EN_AU,
    VOLTRA_LAYOUT_EN_CA,
    VOLTRA_LAYOUT_EN_IN,
    VOLTRA_LAYOUT_DE_DE,
    VOLTRA_LAYOUT_FR_FR,
    VOLTRA_LAYOUT_ES_ES,
    VOLTRA_LAYOUT_IT_IT,
    VOLTRA_LAYOUT_PT_BR,
    VOLTRA_LAYOUT_NL_NL,
    VOLTRA_LAYOUT_RU_RU,
    VOLTRA_LAYOUT_TR_TR,
    VOLTRA_LAYOUT_AR_SA,
    VOLTRA_LAYOUT_HE_IL,
    VOLTRA_LAYOUT_MAX
} voltra_layout_t;

// Modifier state
typedef struct {
    bool ctrl;
    bool shift;
    bool alt;          // either alt
    bool meta;         // either super/windows
    bool alt_gr;       // right alt
} voltra_modifiers_t;

// A layout table: four 128-entry maps for normal, shift, alt_gr, and caps
typedef struct {
    voltra_layout_t id;
    const char* code;                      // "en-US"
    const char* name;                      // "English (US)"
    const uint16_t* normal;                // 128 codepoints for set-1 codes 0x00-0x7F
    const uint16_t* shift;
    const uint16_t* alt_gr;
    const uint16_t* caps;                  // normal map but with letters uppercased
} voltra_layout_table_t;

// The keyboard layout engine state
typedef struct {
    bool initialized;
    voltra_layout_t current;
    voltra_modifiers_t mods;
    bool caps_lock;
    bool num_lock;
    bool scroll_lock;
    uint8_t repeat_rate;                   // chars per second
    uint16_t repeat_delay_ms;              // delay before repeat starts
    uint16_t last_scancode;
    uint32_t last_key_time_ms;
    bool repeat_active;

    // Compose key state (for dead keys: ' -> e -> e, etc.)
    bool compose_active;
    uint32_t compose_buffer;
    uint8_t compose_length;

    // Statistics
    uint64_t keys_pressed;
    uint64_t chars_emitted;
    uint32_t unknown_scancodes;
} voltra_kbd_layout_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int keyboard_layout_init(void);
void keyboard_layout_shutdown(void);

// Layout selection
int keyboard_set_layout(voltra_layout_t layout);
voltra_layout_t keyboard_get_layout(void);
const char* keyboard_layout_code(voltra_layout_t layout);
const char* keyboard_layout_name(voltra_layout_t layout);
int keyboard_layout_count(void);
int keyboard_next_layout(void);
int keyboard_find_layout(const char* code);

// Scancode translation
int keyboard_translate(uint8_t scancode, voltra_modifiers_t mods, uint32_t* out_codepoint);
uint16_t keyboard_scancode_to_ascii(uint8_t scancode, bool shift, bool caps_lock);

// Modifiers
int keyboard_set_modifier(voltra_modifiers_t* mods, uint8_t scancode, bool pressed);
void keyboard_update_modifiers(uint8_t scancode, bool pressed);
int keyboard_ctrl_held(void);
int keyboard_shift_held(void);
int keyboard_alt_held(void);
int keyboard_meta_held(void);
int keyboard_alt_gr_held(void);
void keyboard_clear_modifiers(void);

// Lock keys
int keyboard_set_caps_lock(bool on);
int keyboard_set_num_lock(bool on);
int keyboard_set_scroll_lock(bool on);
bool keyboard_caps_lock(void);
bool keyboard_num_lock(void);
bool keyboard_scroll_lock(void);

// Key repeat
int keyboard_set_repeat_rate(uint8_t rate);
int keyboard_set_repeat_delay(uint16_t ms);
uint8_t keyboard_repeat_rate(void);
uint16_t keyboard_repeat_delay(void);
bool keyboard_should_repeat(uint8_t scancode, uint32_t now_ms);
int keyboard_stop_repeat(void);

// Compose key (dead-key sequences)
int keyboard_compose_add(uint32_t codepoint);
int keyboard_compose_start(void);
int keyboard_compose_cancel(void);
bool keyboard_compose_active(void);
int keyboard_compose_result(uint32_t* out_codepoint);

// Named keys (for the Settings key-remap UI)
const char* keyboard_scancode_name(uint8_t scancode);
uint8_t keyboard_scancode_from_name(const char* name);
bool keyboard_is_modifier_scancode(uint8_t scancode);
bool keyboard_is_function_key(uint8_t scancode);

// Diagnostics
int keyboard_layout_self_test(void);
void keyboard_dump_layout(void);
uint64_t keyboard_keys_pressed(void);
uint32_t keyboard_unknown_scancodes(void);

#endif // VOLTRA_KEYBOARD_LAYOUT_H
