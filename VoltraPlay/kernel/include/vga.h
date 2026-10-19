/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - VGA TEXT CONSOLE AND KERNEL LOGGING
 * ============================================================================
 *
 * See src/vga.c for the implementation and the reasoning behind the printf
 * subset that lives there.
 *
 * SCOPE OF THIS HEADER
 * Everything the kernel can say to a human goes through here. There is no
 * second logging path. If it is not on the console it is not in the log, which
 * means a crash dump is always reproducible from what was printed.
 * ============================================================================
 */

#ifndef VOLTRAPLAY_VGA_H
#define VOLTRAPLAY_VGA_H

#include "vtypes.h"

// The compiler ships stdarg.h. It is freestanding-safe: it defines the
// va_list machinery with pure compiler builtins and pulls in no runtime.
#include <stdarg.h>

// ----------------------------------------------------------------------------
// VGA HARDWARE MAP
//
// The legacy VGA text buffer is 80x25 character cells at 0xB8000. Each cell is
// a 16-bit word: the low byte is the character, the high byte is the attribute.
// ----------------------------------------------------------------------------

// Physical address of the colour text framebuffer. This is a #define, not a
// variable: the VGA text buffer is fixed at this physical address on every
// PC-compatible machine, it is not discovered at runtime, and a variable would
// only add an indirection the optimiser would have to prove away.
#define VGA_PHYS_BASE         0xC000B800u   // colour text framebuffer
#define VGA_MONO_PHYS_BASE    0xC000B000u   // monochrome text framebuffer

#define VGA_WIDTH             80
#define VGA_HEIGHT            25
#define VGA_ROWS              VGA_HEIGHT
#define VGA_COLS              VGA_WIDTH
#define VGA_TOTAL_CELLS       (VGA_ROWS * VGA_COLS)

// CRTC (cathode ray tube controller) registers at 0x3D4/0x3D5. The index
// register selects which register you are about to read or write; the data
// register holds the value. Every cursor and mode change goes through here.
//
// These are named by what they select rather than by their numbers, because
// "write 0x0F to the cursor location register" is meaningless six months later
// and "write the low byte of the cursor position" is not.
#define VGA_CRTC_INDEX        0x3D4u
#define VGA_CRTC_DATA         0x3D5u

// Monochrome CRTC. Some very old hardware uses 0x3B4 instead of 0x3D4.
#define VGA_MONO_CRTC_INDEX   0x3B4u
#define VGA_MONO_CRTC_DATA    0x3B5u

// Index values for the CRTC registers this kernel touches.
#define VGA_CRTC_CURSOR_START 0x0Au   // cursor scan line start and mask
#define VGA_CRTC_CURSOR_END   0x0Bu   // cursor scan line end
#define VGA_CRTC_CURSOR_LOW   0x0Eu   // cursor position, low 8 bits
#define VGA_CRTC_CURSOR_HIGH  0x0Fu   // cursor position, high 8 bits
#define VGA_CRTC_ATTR_MODE   0x10u   // attribute mode control
#define VGA_CRTC_PEL_MASK     0x12u   // write/read mask

// Monochrome CRTC index values, which differ from the colour ones.
#define VGA_MONO_CURSOR_START 0x0Bu
#define VGA_MONO_CURSOR_END   0x0Cu
#define VGA_MONO_CURSOR_LOW   0x0Du
#define VGA_MONO_CURSOR_HIGH  0x0Eu

// ----------------------------------------------------------------------------
// COLOUR ATTRIBUTES
//
// An attribute byte is 0xBBFGGRR: the top bit is intensity (which is why the
// normal bright colours are listed as bright_blue not just blue), then the
// background colour, then the foreground colour.
// ----------------------------------------------------------------------------

#define VGA_ATTR_BLACK        0x00
#define VGA_ATTR_BLUE         0x01
#define VGA_ATTR_GREEN        0x02
#define VGA_ATTR_CYAN         0x03
#define VGA_ATTR_RED          0x04
#define VGA_ATTR_MAGENTA      0x05
#define VGA_ATTR_BROWN        0x06
#define VGA_ATTR_LIGHT_GREY   0x07
#define VGA_ATTR_DARK_GREY    0x08
#define VGA_ATTR_LIGHT_BLUE   0x09
#define VGA_ATTR_LIGHT_GREEN  0x0A
#define VGA_ATTR_LIGHT_CYAN   0x0B
#define VGA_ATTR_LIGHT_RED    0x0C
#define VGA_ATTR_LIGHT_MAGENTA 0x0D
#define VGA_ATTR_YELLOW       0x0E
#define VGA_ATTR_WHITE        0x0F

// Foreground-on-background pairs. These are what the log levels use.
// Foreground-on-background pairs. These are what the log levels use.
//
// The macro is spelled with the shift applied to the foreground only, and the
// foreground argument must be the plain attribute (0x0F, not 0xF0). Getting
// that the wrong way round produces a correct-looking pair that renders the
// whole console in the wrong colours, which is why there is a helper below
// rather than 32 hand-written combinations.
#define VGA_MAKE_ATTR(fg, bg) ((uint8_t)(((bg) << 4) | ((fg) & 0x0F)))

#define VGA_ATTR_BLACK_ON_BLACK       VGA_MAKE_ATTR(VGA_ATTR_BLACK,       VGA_ATTR_BLACK)
#define VGA_ATTR_RED_ON_BLACK         VGA_MAKE_ATTR(VGA_ATTR_LIGHT_RED,    VGA_ATTR_BLACK)
#define VGA_ATTR_GREEN_ON_BLACK       VGA_MAKE_ATTR(VGA_ATTR_LIGHT_GREEN,  VGA_ATTR_BLACK)
#define VGA_ATTR_YELLOW_ON_BLACK      VGA_MAKE_ATTR(VGA_ATTR_YELLOW,       VGA_ATTR_BLACK)
#define VGA_ATTR_BLUE_ON_BLACK        VGA_MAKE_ATTR(VGA_ATTR_LIGHT_BLUE,   VGA_ATTR_BLACK)
#define VGA_ATTR_MAGENTA_ON_BLACK     VGA_MAKE_ATTR(VGA_ATTR_LIGHT_MAGENTA,VGA_ATTR_BLACK)
#define VGA_ATTR_CYAN_ON_BLACK        VGA_MAKE_ATTR(VGA_ATTR_LIGHT_CYAN,   VGA_ATTR_BLACK)
#define VGA_ATTR_WHITE_ON_BLACK       VGA_MAKE_ATTR(VGA_ATTR_WHITE,        VGA_ATTR_BLACK)
#define VGA_ATTR_GREY_ON_BLACK        VGA_MAKE_ATTR(VGA_ATTR_LIGHT_GREY,   VGA_ATTR_BLACK)

// The dark variants are not "dimmer", they are a different colour: bit 3 of
// the attribute byte is the intensity bit, so 0x08 is dark grey and 0x07 is
// light grey. Conflating the two is how "greyed out" UI ends up as unreadable
// white on white.
#define VGA_ATTR_DARK_GREY_ON_BLACK   VGA_MAKE_ATTR(VGA_ATTR_DARK_GREY,    VGA_ATTR_BLACK)
#define VGA_ATTR_DARK_GREY_ON_BLUE    VGA_MAKE_ATTR(VGA_ATTR_DARK_GREY,    VGA_ATTR_BLUE)
#define VGA_ATTR_DARK_GREY_ON_WHITE   VGA_MAKE_ATTR(VGA_ATTR_DARK_GREY,    VGA_ATTR_WHITE)

#define VGA_ATTR_LIGHT_GREY_ON_BLACK  VGA_MAKE_ATTR(VGA_ATTR_LIGHT_GREY,   VGA_ATTR_BLACK)
#define VGA_ATTR_LIGHT_RED_ON_BLACK   VGA_MAKE_ATTR(VGA_ATTR_LIGHT_RED,    VGA_ATTR_BLACK)
#define VGA_ATTR_LIGHT_CYAN_ON_BLACK  VGA_MAKE_ATTR(VGA_ATTR_LIGHT_CYAN,   VGA_ATTR_BLACK)
#define VGA_ATTR_LIGHT_GREEN_ON_BLACK VGA_MAKE_ATTR(VGA_ATTR_LIGHT_GREEN,  VGA_ATTR_BLACK)
#define VGA_ATTR_LIGHT_BLUE_ON_BLACK  VGA_MAKE_ATTR(VGA_ATTR_LIGHT_BLUE,   VGA_ATTR_BLACK)

#define VGA_ATTR_WHITE_ON_BLUE        VGA_MAKE_ATTR(VGA_ATTR_WHITE,        VGA_ATTR_BLUE)
#define VGA_ATTR_WHITE_ON_RED         VGA_MAKE_ATTR(VGA_ATTR_WHITE,        VGA_ATTR_LIGHT_RED)
#define VGA_ATTR_YELLOW_ON_BLUE       VGA_MAKE_ATTR(VGA_ATTR_YELLOW,       VGA_ATTR_BLUE)
#define VGA_ATTR_BLACK_ON_GREEN       VGA_MAKE_ATTR(VGA_ATTR_BLACK,        VGA_ATTR_LIGHT_GREEN)
#define VGA_ATTR_BLACK_ON_RED         VGA_MAKE_ATTR(VGA_ATTR_BLACK,        VGA_ATTR_LIGHT_RED)
#define VGA_ATTR_BLACK_ON_YELLOW      VGA_MAKE_ATTR(VGA_ATTR_BLACK,        VGA_ATTR_YELLOW)

// Build an attribute from a foreground and a background at runtime, for the
// UI layers that let the user pick colours.
uint8_t vga_make_attr(uint8_t foreground, uint8_t background);

// ----------------------------------------------------------------------------
// CONSOLE API
// ----------------------------------------------------------------------------

void console_init(void);
void console_clear(void);

void console_putc(char c, uint8_t attr);
void console_puts(const char* s, uint8_t attr);
void console_write(const void* data, size_t length, uint8_t attr);

void console_set_color(uint8_t attr);
uint8_t console_get_color(void);

void console_set_cursor(uint32_t row, uint32_t col);
void console_get_cursor(uint32_t* row, uint32_t* col);

// Write a horizontal rule. Used to delimit subsystems in the boot log so a
// developer can find the phase a boot failed in without counting lines.
void console_hrule(char fill, uint8_t attr);

// Indent the next line by n columns. Used to nest subsystem output under its
// banner so the boot log reads as a tree.
void console_indent_set(uint32_t spaces);

// ----------------------------------------------------------------------------
// FORMATTED OUTPUT
//
// printk is the kernel's printf. It supports the subset documented in vga.c:
// %d %i %u %x %X %o %b %s %c %p %%, the - 0 and space flags, decimal width
// (or *), decimal precision (or *), and the l/ll length modifiers.
//
// There is no heap allocation anywhere in this path. That matters: printk is
// called from the panic handler, which can fire when the heap is corrupted.
// ----------------------------------------------------------------------------

int printk(const char* format, ...);
int kprintf(uint8_t attr, const char* format, ...);

// Format into a caller-supplied buffer. Always NUL-terminates. Returns the
// length the full output would have had, which may exceed what was written,
// following the C99 snprintf convention.
int vsnprintf(char* buffer, size_t buffer_size, const char* format, va_list args);
int ksnprintf(char* buffer, size_t buffer_size, const char* format, ...);

// The same formatter, writing nothing to the console. Used by the subsystems
// that build a diagnostic string before deciding whether it is worth showing:
// the fault decoder assembles a description, the VMX loader assembles a
// rejection reason, and neither should print anything until it knows the
// message is complete.
int printk_to_buffer(char* buffer, size_t buffer_size, const char* format, ...);

// ----------------------------------------------------------------------------
// SUBSYSTEM BANNERS AND LOG LEVELS
//
// Every subsystem prints one of these when it initialises. The result is a
// boot log that reads as a checklist, and a developer can tell exactly how far
// the boot got before a fault.
// ----------------------------------------------------------------------------

#define KLOG_OK        VGA_ATTR_GREEN_ON_BLACK
#define KLOG_INFO      VGA_ATTR_CYAN_ON_BLACK
#define KLOG_WARN      VGA_ATTR_YELLOW_ON_BLACK
#define KLOG_ERROR     VGA_ATTR_LIGHT_RED << 4 | VGA_ATTR_BLACK
#define KLOG_DEBUG     VGA_ATTR_DARK_GREY << 4 | VGA_ATTR_BLACK

// Announce a subsystem: "[ OK ] PMM: physical memory manager"
// Passing a description and a 0/1 result keeps the call sites uniform so a
// missing subsystem is obvious as a gap in the log rather than a silent skip.
void banner_init(const char* subsystem, const char* description, bool ok);
void banner_phase(const char* text);
void klog_warn(const char* format, ...);
void klog_error(const char* format, ...);
void klog_debug(const char* format, ...);

// ----------------------------------------------------------------------------
// KERNEL LOG RING BUFFER
//
// The last 128 formatted lines are retained so a panic can dump the context
// that led to it. Without this, a fault in a rarely-taken path is almost
// impossible to diagnose from the screen alone.
// ----------------------------------------------------------------------------

int klogf(uint8_t attr, const char* format, ...);
uint32_t klog_count_lines(void);
int klog_get_line(uint32_t index, char* buffer, size_t buffer_size);
void klog_dump(void);
void klog_clear(void);

// ----------------------------------------------------------------------------
// PANIC
//
// A failed invariant. Halts the CPU forever after printing the reason, the
// preceding log lines, and the state it had. Never returns.
// ----------------------------------------------------------------------------

NORETURN void panic(const char* format, ...);

bool kernel_panicked(void);
const char* kernel_panic_message(void);

#endif /* VOLTRAPLAY_VGA_H */