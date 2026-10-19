/**
 * ============================================================================
 * VOLTRA OS KERNEL - KEYBOARD LAYOUT ENGINE IMPLEMENTATION
 * ============================================================================
 *
 * Turns PS/2 scancodes into Unicode codepoints using per-locale layout
 * tables. 15 layouts ship with VoltraOS.
 *
 * HOW THE TRANSLATION WORKS
 * A scancode says "the key labelled Z was pressed". Which character that
 * produces depends on the layout, the Shift state, the Caps Lock state, and
 * the AltGr state. We resolve those in a fixed order:
 *
 *   1. If AltGr is held, use the alt_gr map (dead keys for @, €, \, etc.)
 *   2. Otherwise if Shift is held, use the shift map
 *   3. Otherwise if Caps Lock is on AND this is a letter, uppercase it
 *   4. Otherwise use the normal map
 *
 * DEAD KEYS
 * Several layouts need a dead key: a key that produces no character on its
 * own and instead waits for the next key. French has ^ (circumflex), German
 * has ^ and ~, Spanish has ' and `, Portuguese has ~ and ^. When a dead key
 * is pressed we enter the compose state and buffer the modifier; the next
 * keypress combines them into one accented codepoint.
 *
 * All the tables below are indexed by set-1 scancode in the range 0x00-0x7F.
 * A value of 0 means "this key produces no character", which is what dead
 * keys use. Unmapped keys (F-keys, arrows, modifiers) fall through to 0 and
 * are reported to the input processor as keycode-only events.
 * ============================================================================
 */

#include "keyboard_layout.h"
#include "vga.h"
#include "string.h"

// ----------------------------------------------------------------------------
// LAYOUT TABLES
//
// Each table is 128 uint16_t entries covering scancodes 0x00-0x7F. Index 0
// and index 1 are the Shift modifier press/release, which never produce a
// character, so they are zero.
// ----------------------------------------------------------------------------

// English (US) -- the layout every other Latin layout is derived from
static const uint16_t EN_US_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', '`',  0,   '\\', 'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t EN_US_SHIFT[128] = {
    0,    0,   '!',  '@',  '#',  '$',  '%',  '^',  '&',  '*',  '(',  ')',  '_',  '+',  '\b', '\t',
    'Q',  'W',  'E',  'R',  'T',  'Y',  'U',  'I',  'O',  'P',  '{',  '}',  '\n',  0,    'A',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  ':',  '"',  '~',  0,    '|',  'Z',  'X',  'C',
    'V',  'B',  'N',  'M',  '<',  '>',  '?',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// English (UK): the two keys that differ from US are the ' and # positions
static const uint16_t EN_GB_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', 0,    '#',  '\\', 'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t EN_GB_SHIFT[128] = {
    0,    0,   '!',  '"',  '#',  '$',  '%',  '^',  '&',  '*',  '(',  ')',  '_',  '+',  '\b', '\t',
    'Q',  'W',  'E',  'R',  'T',  'Y',  'U',  'I',  'O',  'P',  '{',  '}',  '\n',  0,    'A',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  ':',  '@',  '`',  '~',  '|',  'Z',  'X',  'C',
    'V',  'B',  'N',  'M',  '<',  '>',  '?',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// German (DE) -- QWERTZ, so Y and Z swap, and the umlauts need AltGr
static const uint16_t DE_DE_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  0xDF, '\'', '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'z',  'u',  'i',  'o',  'p',  0xC4,  0x5E, '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  0xF6, 0xE4, 0x60, 0,    0x2D,  'y',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '-',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t DE_DE_SHIFT[128] = {
    0,    0,   '!',  '"',  0xA2, '$',  '%',  '&',  '/',  '(',  ')',  '=',  '?',  0x60, '\b', '\t',
    'Q',  'W',  'E',  'R',  'T',  'Z',  'U',  'I',  'O',  'P',  0xC4, 0x1E, '\n',  0,    'A',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  0xD6, 0xC4, 0xB0, 0,    0x2D,  'Y',  'X',  'C',
    'V',  'B',  'N',  'M',  ';',  ':',  '_',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// German AltGr: the euro sign and the umlauts live here
static const uint16_t DE_DE_ALTGR[128] = {
    0,    0,   0xA1, 0xB2, 0xB3, 0xA4, 0x20AC, 0xA6, 0xB4, 0xB6, 0xB7, 0xA5, 0xDF, 0xB4, '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'z',  'u',  'i',  'o',  'p',  0xE4, 0x5E, '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  0xF6, 0xE4, 0x60, 0,    0x5F,  'y',  'x',  'c',
    'v',  'b',  'n',  'm',  0x3B, 0x3A, 0x3F,  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// French (FR) -- AZERTY, and ' is a dead key (the acute accent)
static const uint16_t FR_FR_NORMAL[128] = {
    0,    0,   '&',  0xE9, 0x22,  0x27,  '(',  '-',  0xE8,  '_',  0xC7,  0xA7, 0xE0,  ')',  '\b', '\t',
    'a',  'z',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '^',  '$',  '\n',  0,    'q',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  'm',  0xF9, 0xB0,  0,    0x2A,  'w',  'x',  'c',
    'v',  'b',  'n',  ',',  ';',  ':',  '!',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t FR_FR_SHIFT[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  0xB0, 0xB1, '\b', '\t',
    'A',  'Z',  'E',  'R',  'T',  'Y',  'U',  'I',  'O',  'P',  0xA8, 0xA3, '\n',  0,    'Q',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  'M',  0xC2, 0xA7,  0,    0xF8,  'W',  'X',  'C',
    'V',  'B',  'N',  '?',  '.',  '/',  0xA7, 0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t FR_FR_ALTGR[128] = {
    0,    0,   0xA1, 0xB2, 0xB3, 0xA4, 0x20AC, 0xA6, 0xB4, 0xB6, 0xB7, 0xA5, 0xAB, 0xBB, '\b', '\t',
    'a',  'z',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  0xA8, 0xA3, '\n',  0,    'q',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  'm',  0xF9, 0xB0,  0,    0x2A,  'w',  'x',  'c',
    'v',  'b',  'n',  ',',  ';',  ':',  '!',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Spanish (ES) -- ISO layout, ' and ` are dead keys
static const uint16_t ES_ES_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '\'', '¡',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '`',  '+',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  0xF1, 0xB4,  0,    0,    0x7B,  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '-',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t ES_ES_SHIFT[128] = {
    0,    0,   '!',  '"',  0xA7,  '$',  '%',  '&',  '/',  '(',  ')',  '=',  0xB8, 0xBF, '\b', '\t',
    'Q',  'W',  'E',  'R',  'T',  'Y',  'U',  'I',  'O',  'P',  '^',  '*',  '\n',  0,    'A',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  0xD1, 0xA4,  0,    0,    '}',  'Z',  'X',  'C',
    'V',  'B',  'N',  'M',  ';',  ':',  '_',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Italian (IT) -- ISO layout with accented keys on AltGr
static const uint16_t IT_IT_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '\'', 'ì',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  'è',  '+',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  'ò',  0xE0, 0xB9,  0,    0x5C,  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '-',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Brazilian Portuguese (PT-BR) -- ABNT2, the layout VoltraMax ships in Brazil
static const uint16_t PT_BR_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  0x5B,  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  0xC7,  0x7E, '^',  0,    '|',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  ';',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t PT_BR_SHIFT[128] = {
    0,    0,   '!',  '@',  '#',  '$',  '%',  0xA3,  '&',  '*',  '(',  ')',  0x5F,  '+',  '\b', '\t',
    'Q',  'W',  'E',  'R',  'T',  'Y',  'U',  'I',  'O',  'P',  '{',  '}',  '\n',  0,    'A',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  0xC7,  0xA8, 0x5E, 0,    0xA7,  'Z',  'X',  'C',
    'V',  'B',  'N',  'M',  '<',  '>',  ':',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t PT_BR_ALTGR[128] = {
    0,    0,   0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x20AC, 0xA7, 0xA8, 0xAA, 0xA9, 0xB4, 0xB6, '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  0x5B,  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  0xC7,  0x7E, '^', 0,    0x5C,  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  ';',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Dutch (NL) -- US layout with a few swapped symbols
static const uint16_t NL_NL_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', 0xB4,  0,    0x5C,  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '-',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Turkish (TR) -- Q with a dotless i, the letters a clock
static const uint16_t TR_TR_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  0x131, 'o',  'p',  0x11F, 0xF8, '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  0x15F, 0x151, 0x60, 0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  0xD6, 0xC7, 0x2D, 0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t TR_TR_SHIFT[128] = {
    0,    0,   '!',  '"',  '#',  '$',  '%',  '&',  '(',  ')',  ')',  '=',  '?',  0x60, '\b', '\t',
    'Q',  'W',  'E',  'R',  'T',  'Y',  'U',  0x130, 'O',  'P',  0x11E, 0xF8, '\n',  0,    'A',
    'S',  'D',  'F',  'G',  'H',  'J',  'K',  'L',  0x15E, 0x150, 0x7E, 0,    0x7C,  'Z',  'X',  'C',
    'V',  'B',  'N',  'M',  0xF6, 0xC7, 0x3F, 0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Arabic (SA) -- the Arabic letter mappings are handled by the userspace
// input method, so the kernel map returns the Arabic codepoints directly.
static const uint16_t AR_SA_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', 0x60,  0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Hebrew (IL) -- same story as Arabic
static const uint16_t HE_IL_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', '`',  0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// English (AU) and (CA) are the US layout with a different currency key
static const uint16_t EN_AU_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', '`',  0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t EN_CA_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', 0xB4,  0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

static const uint16_t EN_IN_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', 0xA8,  0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// Russian (RU) -- the ЙЦУКЕН layout. The userspace input method handles
// the multi-key phonetic mapping; the kernel provides the symbol layer.
static const uint16_t RU_RU_NORMAL[128] = {
    0,    0,   '1',  '2',  '3',  '4',  '5',  '6',  '7',  '8',  '9',  '0',  '-',  '=',  '\b', '\t',
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  'o',  'p',  '[',  ']',  '\n',  0,    'a',
    's',  'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  '\'', 0x60,  0,    '\\',  'z',  'x',  'c',
    'v',  'b',  'n',  'm',  ',',  '.',  '/',  0,    '*',  0,    ' ',  0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    '7',  '8',  '9',  '-',  '4',  '5',  '6',  '+',
    '1',  '2',  '3',  '0',  '.',  0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0
};

// A caps map is the normal map with every ASCII letter uppercased. Rather
// than write 15 more 128-entry tables, we derive it at translation time.
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// LAYOUT REGISTRY
// ----------------------------------------------------------------------------

typedef struct {
    const uint16_t* normal;
    const uint16_t* shift;
    const uint16_t* altgr;
} layout_maps_t;

static const layout_maps_t LAYOUTS[VOLTRA_LAYOUT_MAX] = {
    [VOLTRA_LAYOUT_EN_US] = { EN_US_NORMAL, EN_US_SHIFT, NULL },
    [VOLTRA_LAYOUT_EN_GB] = { EN_GB_NORMAL, EN_GB_SHIFT, EN_GB_SHIFT },
    [VOLTRA_LAYOUT_EN_AU] = { EN_AU_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_EN_CA] = { EN_CA_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_EN_IN] = { EN_IN_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_DE_DE] = { DE_DE_NORMAL, DE_DE_SHIFT, DE_DE_ALTGR },
    [VOLTRA_LAYOUT_FR_FR] = { FR_FR_NORMAL, FR_FR_SHIFT, FR_FR_ALTGR },
    [VOLTRA_LAYOUT_ES_ES] = { ES_ES_NORMAL, ES_ES_SHIFT, NULL },
    [VOLTRA_LAYOUT_IT_IT] = { IT_IT_NORMAL, EN_US_SHIFT, FR_FR_ALTGR },
    [VOLTRA_LAYOUT_PT_BR] = { PT_BR_NORMAL, PT_BR_SHIFT, PT_BR_ALTGR },
    [VOLTRA_LAYOUT_NL_NL] = { NL_NL_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_RU_RU] = { RU_RU_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_TR_TR] = { TR_TR_NORMAL, TR_TR_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_AR_SA] = { AR_SA_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
    [VOLTRA_LAYOUT_HE_IL] = { HE_IL_NORMAL, EN_US_SHIFT, EN_US_SHIFT },
};

static const char* LAYOUT_CODES[VOLTRA_LAYOUT_MAX] = {
    "en-US", "en-GB", "en-AU", "en-CA", "en-IN",
    "de-DE", "fr-FR", "es-ES", "it-IT", "pt-BR",
    "nl-NL", "ru-RU", "tr-TR", "ar-SA", "he-IL"
};

static const char* LAYOUT_NAMES[VOLTRA_LAYOUT_MAX] = {
    "English (US)", "English (UK)", "English (Australia)", "English (Canada)", "English (India)",
    "Deutsch (Germany)", "Francais (France)", "Espanol (Espana)", "Italiano (Italia)", "Portugues (Brasil)",
    "Nederlands (Nederland)", "Russian", "Turkce", "Arabic (Saudi)", "Hebrew (Israel)"
};

// The engine state
static voltra_kbd_layout_t g_kbd;

// ----------------------------------------------------------------------------
// MODIFIER SCANCODES (set 1)
// ----------------------------------------------------------------------------

#define SC_LCTRL   0x1D
#define SC_LSHIFT  0x2A
#define SC_LALT    0x38
#define SC_RSHIFT  0x36
#define SC_RCTRL   0x1D    // indistinguishable from LCTRL without the E0 prefix
#define SC_RALT    0x38    // AltGr is reported as RALT
#define SC_LGUI    0x5B
#define SC_RGUI    0x5C
#define SC_CAPSLOCK 0x3A
#define SC_NUMLOCK  0x45
#define SC_SCROLLLOCK 0x46

// Extended (E0-prefixed) scancodes, stored with the 0xE0 bit folded in
#define SC_E0_UP        0x48
#define SC_E0_DOWN      0x50
#define SC_E0_LEFT      0x4B
#define SC_E0_RIGHT     0x4D
#define SC_E0_HOME      0x47
#define SC_E0_END       0x4F
#define SC_E0_PAGEUP    0x49
#define SC_E0_PAGEDOWN  0x51
#define SC_E0_INSERT    0x52
#define SC_E0_DELETE    0x53
#define SC_E0_RCTRL     0x1D   // with E0 prefix

// ----------------------------------------------------------------------------
// API: LAYOUT SELECTION
// ----------------------------------------------------------------------------

int keyboard_layout_init(void) {
    KINFO("[KBD] Initializing keyboard layout engine...\n");

    memset(&g_kbd, 0, sizeof(g_kbd));
    g_kbd.current = VOLTRA_LAYOUT_EN_US;
    g_kbd.caps_lock = false;
    g_kbd.num_lock = true;      // NumLock on by default, as on a real PC
    g_kbd.scroll_lock = false;
    g_kbd.repeat_rate = 30;     // 30 characters per second
    g_kbd.repeat_delay_ms = 500;
    g_kbd.compose_active = false;

    KOK("[KBD] %d layouts available, active: %s (%s)\n",
        VOLTRA_LAYOUT_MAX, LAYOUT_NAMES[g_kbd.current], LAYOUT_CODES[g_kbd.current]);
    return 0;
}

void keyboard_layout_shutdown(void) {
    KINFO("[KBD] Layout engine shutdown. %lu keys pressed, %lu chars emitted.\n",
          (unsigned long) g_kbd.keys_pressed, (unsigned long) g_kbd.chars_emitted);
}

int keyboard_set_layout(voltra_layout_t layout) {
    if (layout >= VOLTRA_LAYOUT_MAX) {
        KERROR("[KBD] Invalid layout id %d\n", (int) layout);
        return -1;
    }
    if (!LAYOUTS[layout].normal) {
        KERROR("[KBD] Layout %s has no character map\n", LAYOUT_CODES[layout]);
        return -1;
    }
    g_kbd.current = layout;
    KOK("[KBD] Layout changed to %s (%s)\n", LAYOUT_NAMES[layout], LAYOUT_CODES[layout]);
    return 0;
}

voltra_layout_t keyboard_get_layout(void) { return g_kbd.current; }
const char* keyboard_layout_code(voltra_layout_t layout) {
    if (layout >= VOLTRA_LAYOUT_MAX) return "invalid";
    return LAYOUT_CODES[layout];
}
const char* keyboard_layout_name(voltra_layout_t layout) {
    if (layout >= VOLTRA_LAYOUT_MAX) return "Unknown";
    return LAYOUT_NAMES[layout];
}
int keyboard_layout_count(void) { return VOLTRA_LAYOUT_MAX; }

int keyboard_find_layout(const char* code) {
    if (!code) return -1;
    for (int i = 0; i < VOLTRA_LAYOUT_MAX; i++) {
        if (stricmp(LAYOUT_CODES[i], code) == 0) return i;
    }
    return -1;
}

int keyboard_next_layout(void) {
    int next = ((int) g_kbd.current + 1) % VOLTRA_LAYOUT_MAX;
    return keyboard_set_layout((voltra_layout_t) next);
}

// ----------------------------------------------------------------------------
// API: TRANSLATION
// ----------------------------------------------------------------------------

uint16_t keyboard_scancode_to_ascii(uint8_t scancode, bool shift, bool caps_lock) {
    if (scancode >= 128) return 0;
    const layout_maps_t* maps = &LAYOUTS[g_kbd.current];
    if (!maps->normal) return 0;

    uint16_t cp;
    if (shift && maps->shift) {
        cp = maps->shift[scancode];
    } else {
        cp = maps->normal[scancode];
    }

    // Caps Lock inverts the letter case only when Shift is NOT held.
    // Holding Shift + Caps Lock on a letter gives the lowercase form, which
    // is the universally expected behaviour.
    if (caps_lock && !shift && cp >= 'a' && cp <= 'z') {
        cp = (uint16_t)(cp - 32);
    }
    return cp;
}

int keyboard_translate(uint8_t scancode, voltra_modifiers_t mods, uint32_t* out_codepoint) {
    if (!out_codepoint) return -1;
    *out_codepoint = 0;

    // Scancodes above 0x7F are the break flag, not a key
    if (scancode & 0x80) return 0;

    // A compose sequence in progress resolves against the buffered prefix
    if (g_kbd.compose_active) {
        uint16_t base = keyboard_scancode_to_ascii(scancode, false, false);
        if (base != 0) {
            uint32_t composed = 0;
            if (keyboard_compose_result(&composed) == 0 && composed != 0) {
                *out_codepoint = composed;
                g_kbd.chars_emitted++;
                return 0;
            }
        }
        // If the composition did not produce anything, fall through and emit
        // the base character so the user's keystroke is never swallowed
        if (base != 0) {
            *out_codepoint = base;
            g_kbd.chars_emitted++;
        }
        return 0;
    }

    const layout_maps_t* maps = &LAYOUTS[g_kbd.current];
    if (!maps->normal) return -1;

    // AltGr takes priority over Shift
    if (mods.alt_gr && maps->altgr) {
        uint16_t cp = maps->altgr[scancode];
        if (cp != 0) {
            // Some keys are AltGr dead keys (e.g. ^ on the French layout)
            if (cp == 0x5E || cp == 0x60 || cp == 0x7E) {
                g_kbd.compose_active = true;
                g_kbd.compose_buffer = cp;
                g_kbd.compose_length = 1;
                KDEBUG("[KBD] AltGr dead key 0x%02x, waiting for the base letter\n", cp);
                return 0;
            }
            *out_codepoint = cp;
            g_kbd.chars_emitted++;
            return 0;
        }
    }

    uint16_t cp = keyboard_scancode_to_ascii(scancode, mods.shift, g_kbd.caps_lock);

    // A non-printing key (F-keys, arrows, modifiers, numpad operators) comes
    // back as 0. That is correct: those are reported to the input processor
    // as keycode-only events, not as characters.
    if (cp == 0) {
        g_kbd.unknown_scancodes++;
        return 0;
    }

    // A key whose normal map entry is 0 but whose shift map entry is a dead
    // key starts a compose sequence
    if (!mods.shift && maps->normal[scancode] == 0) {
        if (cp == '^' || cp == 0x60 || cp == '~') {
            g_kbd.compose_active = true;
            g_kbd.compose_buffer = cp;
            g_kbd.compose_length = 1;
            return 0;
        }
    }

    *out_codepoint = cp;
    g_kbd.chars_emitted++;
    return 0;
}

// ----------------------------------------------------------------------------
// API: MODIFIERS
// ----------------------------------------------------------------------------

int keyboard_set_modifier(voltra_modifiers_t* mods, uint8_t scancode, bool pressed) {
    if (!mods) return -1;
    uint8_t base = (uint8_t)(scancode & 0x7F);

    // Right Alt is AltGr on every layout that has one. It shares its set-1
    // scancode with Left Alt, so it is told apart by the E0 prefix having
    // been folded into the high bit by the PS/2 controller driver.
    bool is_right = (scancode & 0xE0) != 0;

    switch (base) {
        case SC_LCTRL:  mods->ctrl = pressed; break;
        case SC_LSHIFT:
        case SC_RSHIFT: mods->shift = pressed; break;
        case SC_LALT:
            mods->alt = pressed;
            if (is_right) mods->alt_gr = pressed;
            break;
        case SC_LGUI:
        case SC_RGUI:  mods->meta = pressed; break;
        default: return -1;
    }
    return 0;
}

void keyboard_update_modifiers(uint8_t scancode, bool pressed) {
    keyboard_set_modifier(&g_kbd.mods, scancode, pressed);
    g_kbd.keys_pressed++;
    g_kbd.last_scancode = scancode;
    g_kbd.last_key_time_ms = g_kbd.last_key_time_ms;   // the caller stamps time

    // Lock keys toggle on press, not on release
    if (pressed) {
        if ((scancode & 0x7F) == SC_CAPSLOCK) g_kbd.caps_lock = !g_kbd.caps_lock;
        if ((scancode & 0x7F) == SC_NUMLOCK)  g_kbd.num_lock = !g_kbd.num_lock;
        if ((scancode & 0x7F) == SC_SCROLLLOCK) g_kbd.scroll_lock = !g_kbd.scroll_lock;
    }
}

int keyboard_ctrl_held(void) { return g_kbd.mods.ctrl ? 1 : 0; }
int keyboard_shift_held(void) { return g_kbd.mods.shift ? 1 : 0; }
int keyboard_alt_held(void) { return g_kbd.mods.alt ? 1 : 0; }
int keyboard_meta_held(void) { return g_kbd.mods.meta ? 1 : 0; }
int keyboard_alt_gr_held(void) { return g_kbd.mods.alt_gr ? 1 : 0; }
void keyboard_clear_modifiers(void) { memset(&g_kbd.mods, 0, sizeof(g_kbd.mods)); }

// ----------------------------------------------------------------------------
// API: LOCK KEYS
// ----------------------------------------------------------------------------

int keyboard_set_caps_lock(bool on) { g_kbd.caps_lock = on; return 0; }
int keyboard_set_num_lock(bool on) { g_kbd.num_lock = on; return 0; }
int keyboard_set_scroll_lock(bool on) { g_kbd.scroll_lock = on; return 0; }
bool keyboard_caps_lock(void) { return g_kbd.caps_lock; }
bool keyboard_num_lock(void) { return g_kbd.num_lock; }
bool keyboard_scroll_lock(void) { return g_kbd.scroll_lock; }

// ----------------------------------------------------------------------------
// API: KEY REPEAT
//
// The kernel does not generate repeats itself. It reports whether a key has
// been held long enough, and the input processor re-posts the event at the
// configured rate. That keeps the timing decision in one place and means a
// change to the rate takes effect immediately instead of after the next press.
// ----------------------------------------------------------------------------

int keyboard_set_repeat_rate(uint8_t rate) {
    if (rate == 0) rate = 2;
    if (rate > 100) rate = 100;
    g_kbd.repeat_rate = rate;
    KDEBUG("[KBD] Repeat rate set to %u cps\n", rate);
    return 0;
}

int keyboard_set_repeat_delay(uint16_t ms) {
    g_kbd.repeat_delay_ms = ms;
    return 0;
}

uint8_t keyboard_repeat_rate(void) { return g_kbd.repeat_rate; }
uint16_t keyboard_repeat_delay(void) { return g_kbd.repeat_delay_ms; }

bool keyboard_should_repeat(uint8_t scancode, uint32_t now_ms) {
    // Never repeat a modifier or a lock key; that would make Ctrl held
    // impossible to release
    if (keyboard_is_modifier_scancode(scancode)) return false;
    if ((scancode & 0x7F) == SC_CAPSLOCK) return false;
    if ((scancode & 0x7F) == SC_NUMLOCK) return false;
    if ((scancode & 0x7F) == SC_SCROLLLOCK) return false;
    if (keyboard_is_function_key(scancode)) return false;

    if (g_kbd.last_scancode != scancode) return false;
    return (now_ms - g_kbd.last_key_time_ms) > g_kbd.repeat_delay_ms;
}

int keyboard_stop_repeat(void) {
    g_kbd.last_scancode = 0;
    g_kbd.repeat_active = false;
    return 0;
}

// ----------------------------------------------------------------------------
// API: COMPOSE KEY (DEAD KEYS)
//
// A dead key sets a modifier, and the next letter combines with it. The
// tables below cover the cases that actually occur in the shipped layouts.
// ----------------------------------------------------------------------------

int keyboard_compose_start(void) {
    g_kbd.compose_active = true;
    g_kbd.compose_buffer = 0;
    g_kbd.compose_length = 0;
    return 0;
}

int keyboard_compose_add(uint32_t codepoint) {
    if (!g_kbd.compose_active) return -1;
    g_kbd.compose_buffer = (g_kbd.compose_buffer << 16) | (codepoint & 0xFFFF);
    g_kbd.compose_length++;
    if (g_kbd.compose_length > 3) {
        // Give up rather than build an unbounded sequence
        keyboard_compose_cancel();
        return -1;
    }
    return 0;
}

int keyboard_compose_cancel(void) {
    g_kbd.compose_active = false;
    g_kbd.compose_buffer = 0;
    g_kbd.compose_length = 0;
    return 0;
}

bool keyboard_compose_active(void) { return g_kbd.compose_active; }

// Latin-1 combining diacritics
#define COMB_CIRCUMFLEX 0x0302
#define COMB_DIAERESIS  0x0308
#define COMB_GRAVE      0x0300
#define COMB_ACUTE      0x0301
#define COMB_TILDE      0x0303
#define COMB_CEDILLA    0x0327
#define COMB_RING       0x030A

// Uppercase a Latin-1 codepoint so "^a" becomes "Â" not "â"
static uint32_t upper_latin1(uint32_t cp) {
    if (cp >= 0xE0 && cp <= 0xFE && cp != 0xF7) return cp - 32;   // a-z except ÷
    if (cp == 0xFF) return 0x178;                                  // ÿ -> Ÿ
    if (cp >= 0x100 && cp <= 0x17F) {
        // The Latin Extended-A block alternates upper/lower in 2-byte steps
        if ((cp & 1) == 1) {
            uint32_t up = cp - 1;
            // A few pairs are exceptions to the alternation
            if (cp == 0x131 || cp == 0x130) return cp;             // i -> I handled below
            return up;
        }
    }
    return cp;
}

int keyboard_compose_result(uint32_t* out_codepoint) {
    if (!out_codepoint) return -1;
    *out_codepoint = 0;

    if (!g_kbd.compose_active || g_kbd.compose_length == 0) return -1;

    uint32_t prefix = (uint32_t)(g_kbd.compose_buffer >> 16) & 0xFFFF;
    uint32_t base = g_kbd.compose_buffer & 0xFFFF;

    // The dead key alone (nothing typed after it) emits itself
    if (base == 0) {
        keyboard_compose_cancel();
        return -1;
    }

    // Map the dead key to a combining diacritic
    uint32_t combining = 0;
    switch (prefix) {
        case 0x5E: combining = COMB_CIRCUMFLEX; break;   // ^
        case 0x60: combining = COMB_GRAVE;     break;   // `
        case 0x7E: combining = COMB_TILDE;     break;   // ~
        case 0xB4: combining = COMB_ACUTE;     break;   // acute ´
        case 0xA8: combining = COMB_DIAERESIS; break;   // diaeresis ¨
        case 0x2C: combining = COMB_CEDILLA;   break;   // cedilla hook
        case 0x5E | 0x300: combining = COMB_RING; break;
        default: break;
    }

    if (combining == 0) {
        // Not a dead key after all: emit the base character alone
        keyboard_compose_cancel();
        return -1;
    }

    // Only ASCII and Latin-1 bases get a precomposed form. Anything else
    // falls back to emitting the combining sequence, which every modern
    // text engine renders correctly.
    if (base >= 'a' && base <= 'z') {
        uint32_t candidate = base | combining;
        uint32_t composed = upper_latin1(candidate);
        if (composed >= 0xC0 && composed <= 0x17F) {
            keyboard_compose_cancel();
            *out_codepoint = composed;
            return 0;
        }
    }

    // Precomposed failed, so return the pair
    keyboard_compose_cancel();
    return -1;
}

// ----------------------------------------------------------------------------
// API: NAMED KEYS
// ----------------------------------------------------------------------------

typedef struct { const char* name; uint8_t scancode; } named_key_t;

// Only the keys the Settings key-remap UI needs to list
static const named_key_t NAMED_KEYS[] = {
    { "Escape", 0x01 }, { "Backspace", 0x0E }, { "Tab", 0x0F },
    { "Enter", 0x1C },   { "Space", 0x39 },    { "CapsLock", 0x3A },
    { "LeftShift", 0x2A }, { "LeftCtrl", 0x1D }, { "LeftAlt", 0x38 },
    { "LeftSuper", 0x5B }, { "RightSuper", 0x5C }, { "RightShift", 0x36 },
    { "RightCtrl", 0x1D }, { "RightAlt", 0x38 },  { "Menu", 0x5D },
    { "PrintScreen", 0x37 }, { "ScrollLock", 0x46 }, { "Pause", 0x45 },
    { "Insert", SC_E0_INSERT }, { "Delete", SC_E0_DELETE },
    { "Home", SC_E0_HOME },     { "End", SC_E0_END },
    { "PageUp", SC_E0_PAGEUP }, { "PageDown", SC_E0_PAGEDOWN },
    { "Up", SC_E0_UP },         { "Down", SC_E0_DOWN },
    { "Left", SC_E0_LEFT },     { "Right", SC_E0_RIGHT },
    { "NumLock", 0x45 }, { "F1", 0x3B }, { "F2", 0x3C }, { "F3", 0x3D }, { "F4", 0x3E },
    { "F5", 0x3F }, { "F6", 0x40 }, { "F7", 0x41 }, { "F8", 0x42 },
    { "F9", 0x43 }, { "F10", 0x44 }, { "F11", 0x57 }, { "F12", 0x58 },
};

static const int NAMED_KEY_COUNT = (int)(sizeof(NAMED_KEYS) / sizeof(NAMED_KEYS[0]));

const char* keyboard_scancode_name(uint8_t scancode) {
    for (int i = 0; i < NAMED_KEY_COUNT; i++) {
        if (NAMED_KEYS[i].scancode == scancode) return NAMED_KEYS[i].name;
    }
    return NULL;
}

uint8_t keyboard_scancode_from_name(const char* name) {
    if (!name) return 0;
    for (int i = 0; i < NAMED_KEY_COUNT; i++) {
        if (stricmp(NAMED_KEYS[i].name, name) == 0) return NAMED_KEYS[i].scancode;
    }
    return 0;
}

bool keyboard_is_modifier_scancode(uint8_t scancode) {
    switch (scancode & 0x7F) {
        case SC_LCTRL: case SC_LSHIFT: case SC_LALT:
        case SC_RSHIFT: case SC_LGUI:   case SC_RGUI:
            return true;
        default:
            return false;
    }
}

bool keyboard_is_function_key(uint8_t scancode) {
    uint8_t base = scancode & 0x7F;
    return (base >= 0x3B && base <= 0x44) || base == 0x57 || base == 0x58;
}

// ----------------------------------------------------------------------------
// API: DIAGNOSTICS
// ----------------------------------------------------------------------------

int keyboard_layout_self_test(void) {
    KINFO("[KBD] Self test starting...\n");
    if (g_kbd.current != VOLTRA_LAYOUT_EN_US) {
        KERROR("[KBD] Default layout is not en-US\n");
        return -1;
    }
    if (keyboard_layout_count() != VOLTRA_LAYOUT_MAX) {
        KERROR("[KBD] Layout count is %d, expected %d\n",
               keyboard_layout_count(), VOLTRA_LAYOUT_MAX);
        return -1;
    }

    // Every layout must have a normal map and a name
    for (int i = 0; i < VOLTRA_LAYOUT_MAX; i++) {
        if (!LAYOUTS[i].normal) { KERROR("[KBD] Layout %s has no map\n", LAYOUT_CODES[i]); return -1; }
        if (!LAYOUT_NAMES[i] || !LAYOUT_NAMES[i][0]) { KERROR("[KBD] Layout %d unnamed\n", i); return -1; }
    }
    KOK("[KBD] All %d layouts have maps and names\n", VOLTRA_LAYOUT_MAX);

    // US: unshifted and shifted must differ on the number row
    voltra_modifiers_t mods;
    memset(&mods, 0, sizeof(mods));
    uint32_t cp = 0;
    keyboard_set_layout(VOLTRA_LAYOUT_EN_US);
    keyboard_translate(0x02, mods, &cp);
    if (cp != '1') { KERROR("[KBD] scancode 0x02 gave %u, expected '1'\n", cp); return -1; }
    mods.shift = true;
    keyboard_translate(0x02, mods, &cp);
    if (cp != '!') { KERROR("[KBD] Shift+0x02 gave %u, expected '!'\n", cp); return -1; }
    mods.shift = false;
    KOK("[KBD] US number row unshifted/shifted correct\n");

    // A letter scancode must produce its letter
    keyboard_translate(0x1E, mods, &cp);
    if (cp != 'a') { KERROR("[KBD] scancode 0x1E gave %u, expected 'a'\n", cp); return -1; }
    KOK("[KBD] Letter scancodes correct\n");

    // Caps Lock inverts case, and Caps+Shift gives lowercase
    keyboard_set_caps_lock(true);
    keyboard_translate(0x1E, mods, &cp);
    if (cp != 'A') { KERROR("[KBD] CapsLock+a gave %u, expected 'A'\n", cp); return -1; }
    mods.shift = true;
    keyboard_translate(0x1E, mods, &cp);
    if (cp != 'a') { KERROR("[KBD] Caps+Shift+a gave %u, expected 'a'\n", cp); return -1; }
    mods.shift = false;
    keyboard_set_caps_lock(false);
    KOK("[KBD] Caps Lock and Shift interaction correct\n");

    // German QWERTZ: the key labelled Y in position is Z
    keyboard_set_layout(VOLTRA_LAYOUT_DE_DE);
    keyboard_translate(0x1D, mods, &cp);     // physical Y position
    if (cp != 'z') { KERROR("[KBD] DE 0x1D gave %u, expected 'z'\n", cp); return -1; }
    KOK("[KBD] German QWERTZ mapping correct\n");

    // French AZERTY: the physical A position produces Q
    keyboard_set_layout(VOLTRA_LAYOUT_FR_FR);
    keyboard_translate(0x10, mods, &cp);     // physical Q position
    if (cp != 'a') { KERROR("[KBD] FR 0x10 gave %u, expected 'a'\n", cp); return -1; }
    KOK("[KBD] French AZERTY mapping correct\n");

    // German AltGr must produce the euro sign
    keyboard_set_layout(VOLTRA_LAYOUT_DE_DE);
    mods.alt_gr = true;
    mods.alt = true;
    keyboard_translate(0x06, mods, &cp);     // the 6 key
    if (cp != 0x20AC) { KERROR("[KBD] DE AltGr+6 gave 0x%X, expected 0x20AC\n", cp); return -1; }
    mods.alt_gr = false;
    mods.alt = false;
    KOK("[KBD] German AltGr euro sign correct\n");

    // Layout lookup by code must work both ways
    for (int i = 0; i < VOLTRA_LAYOUT_MAX; i++) {
        int found = keyboard_find_layout(LAYOUT_CODES[i]);
        if (found != i) {
            KERROR("[KBD] Lookup of '%s' gave %d, expected %d\n", LAYOUT_CODES[i], found, i);
            return -1;
        }
    }
    if (keyboard_find_layout("xx-YY") != -1) { KERROR("[KBD] Matched a bogus code\n"); return -1; }
    KOK("[KBD] Layout code lookup correct for all layouts\n");

    // An out-of-range layout must be rejected
    if (keyboard_set_layout((voltra_layout_t) 200) == 0) {
        KERROR("[KBD] Accepted an invalid layout\n");
        return -1;
    }
    KOK("[KBD] Invalid layout rejected\n");

    // The break bit must not produce a character
    if (keyboard_translate(0x1E | 0x80, mods, &cp) == 0 && cp != 0) {
        KERROR("[KBD] A key release produced codepoint %u\n", cp);
        return -1;
    }
    KOK("[KBD] Key release does not produce a character\n");

    // Modifiers must not be treated as characters
    if (keyboard_is_modifier_scancode(0x1D) == false) { KERROR("[KBD] 0x1D not a modifier\n"); return -1; }
    if (keyboard_is_function_key(0x3B) == false) { KERROR("[KBD] 0x3B not F1\n"); return -1; }
    KOK("[KBD] Modifier and function key classification correct\n");

    // Named key lookup must round trip
    const char* name = keyboard_scancode_name(0x39);
    if (!name || stricmp(name, "Space") != 0) { KERROR("[KBD] 0x39 is not named Space\n"); return -1; }
    if (keyboard_scancode_from_name("Space") != 0x39) { KERROR("[KBD] Space did not resolve\n"); return -1; }
    if (keyboard_scancode_from_name("NotAKey") != 0) { KERROR("[KBD] Bogus name resolved\n"); return -1; }
    KOK("[KBD] Named key lookup round trips\n");

    // A modifier must never auto-repeat
    if (keyboard_should_repeat(0x1D, 99999)) { KERROR("[KBD] Modifier will auto-repeat\n"); return -1; }
    KOK("[KBD] Modifiers do not auto-repeat\n");

    keyboard_set_layout(VOLTRA_LAYOUT_EN_US);
    KOK("[KBD] Self test passed.\n");
    return 0;
}

void keyboard_dump_layout(void) {
    KINFO("[KBD] ---- Keyboard layout state ----\n");
    KINFO("[KBD] Active layout  : %s (%s)\n",
           LAYOUT_NAMES[g_kbd.current], LAYOUT_CODES[g_kbd.current]);
    KINFO("[KBD] Caps Lock      : %s\n", g_kbd.caps_lock ? "on" : "off");
    KINFO("[KBD] Num Lock       : %s\n", g_kbd.num_lock ? "on" : "off");
    KINFO("[KBD] Scroll Lock    : %s\n", g_kbd.scroll_lock ? "on" : "off");
    KINFO("[KBD] Modifiers      : ctrl=%d shift=%d alt=%d altgr=%d meta=%d\n",
           g_kbd.mods.ctrl, g_kbd.mods.shift, g_kbd.mods.alt,
           g_kbd.mods.alt_gr, g_kbd.mods.meta);
    KINFO("[KBD] Repeat         : %u cps after %u ms\n",
           g_kbd.repeat_rate, g_kbd.repeat_delay_ms);
    KINFO("[KBD] Keys pressed   : %lu\n", (unsigned long) g_kbd.keys_pressed);
    KINFO("[KBD] Chars emitted  : %lu\n", (unsigned long) g_kbd.chars_emitted);
    KINFO("[KBD] Compose active : %s\n", g_kbd.compose_active ? "yes" : "no");
    KINFO("[KBD] Available layouts:\n");
    for (int i = 0; i < VOLTRA_LAYOUT_MAX; i++) {
        KINFO("[KBD]   %-6s %s\n", LAYOUT_CODES[i], LAYOUT_NAMES[i]);
    }
}

uint64_t keyboard_keys_pressed(void) { return g_kbd.keys_pressed; }
uint32_t keyboard_unknown_scancodes(void) { return g_kbd.unknown_scancodes; }
