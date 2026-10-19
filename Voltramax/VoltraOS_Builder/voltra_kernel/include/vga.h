#ifndef VGA_H
#define VGA_H

#include <stdint.h>
#include <stddef.h>

// ----------------------------------------------------------------------------
// VGA TEXT MODE (80x25 console at physical 0xB8000)
// This is the kernel's logging sink. It works before graphics_init() runs,
// which guarantees the first printk() in kernel_main() always produces output.
// ----------------------------------------------------------------------------

enum vga_color {
    VGA_COLOR_BLACK = 0,
    VGA_COLOR_BLUE = 1,
    VGA_COLOR_GREEN = 2,
    VGA_COLOR_CYAN = 3,
    VGA_COLOR_RED = 4,
    VGA_COLOR_MAGENTA = 5,
    VGA_COLOR_BROWN = 6,
    VGA_COLOR_LIGHT_GREY = 7,
    VGA_COLOR_DARK_GREY = 8,
    VGA_COLOR_LIGHT_BLUE = 9,
    VGA_COLOR_LIGHT_GREEN = 10,
    VGA_COLOR_LIGHT_CYAN = 11,
    VGA_COLOR_LIGHT_RED = 12,
    VGA_COLOR_LIGHT_MAGENTA = 13,
    VGA_COLOR_LIGHT_BROWN = 14,
    VGA_COLOR_WHITE = 15,
};

extern uint8_t terminal_color;

static inline uint8_t vga_entry_color(enum vga_color fg, enum vga_color bg) {
    return fg | bg << 4;
}

void terminal_initialize(void);
void terminal_setcolor(uint8_t color);
void terminal_putentryat(char c, uint8_t color, size_t x, size_t y);
void terminal_putchar(char c);
void terminal_write(const char* data, size_t size);
void terminal_setcursor(int x, int y);
void draw_ui_box(size_t x, size_t y, size_t width, size_t height, uint8_t color, const char* title);

// Direct console output (no formatting)
void console_write(const char* data, size_t size);
void console_putchar(char c);
void printf(const char* data);
void print_hex(uint32_t num);

// ----------------------------------------------------------------------------
// KERNEL LOGGING (printk)
// Supports: %s %c %d %i %u %x %X %p %% with - 0 flags, width, and l/ll/h/z.
// ----------------------------------------------------------------------------

// printk severity levels (foreground color nibble)
#define PRINTK_LEVEL_ERROR 0x4F   // Red
#define PRINTK_LEVEL_WARN  0x0E   // Yellow
#define PRINTK_LEVEL_INFO  0x07   // Light grey
#define PRINTK_LEVEL_DEBUG 0x08   // Dark grey
#define PRINTK_LEVEL_OK    0x0A   // Green

// The standard kernel log entry point
void printk(const char* fmt, ...);

// printk with an explicit severity color
void printk_color(uint8_t level, const char* fmt, ...);

// printf-style formatter (same format support as printk)
void kprintf(const char* fmt, ...);

#define KERROR(...) printk_color(PRINTK_LEVEL_ERROR, __VA_ARGS__)
#define KWARN(...)  printk_color(PRINTK_LEVEL_WARN,  __VA_ARGS__)
#define KINFO(...)  printk_color(PRINTK_LEVEL_INFO,  __VA_ARGS__)
#define KDEBUG(...) printk_color(PRINTK_LEVEL_DEBUG, __VA_ARGS__)
#define KOK(...)    printk_color(PRINTK_LEVEL_OK,    __VA_ARGS__)

// ----------------------------------------------------------------------------
// KERNEL LOG RING BUFFER
// Captures the last 64 formatted lines in kernel memory so the crash handler
// can replay the "last words" of the kernel to the display after a panic.
// ----------------------------------------------------------------------------

#define KLOG_RING_SIZE 64
#define KLOG_LINE_SIZE 128

typedef struct {
    char lines[KLOG_RING_SIZE][KLOG_LINE_SIZE];
    uint8_t levels[KLOG_RING_SIZE];
    uint32_t head;
    uint32_t count;
    uint32_t boot_count;
    uint32_t error_count;
    uint32_t warn_count;
} klog_t;

extern klog_t kernel_log;

void klog_init(void);
void klog_record(const char* line, uint8_t level);
void klog_dump(void);
const char* klog_get(uint32_t index);
void klog_clear(void);
uint32_t klog_error_count(void);
uint32_t klog_warn_count(void);

#endif // VGA_H
