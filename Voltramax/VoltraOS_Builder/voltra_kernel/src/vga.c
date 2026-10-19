/**
 * ============================================================================
 * VOLTRA OS KERNEL - VGA TEXT CONSOLE + KERNEL LOGGING
 * ============================================================================
 *
 * The VGA text buffer at physical address 0xB8000 is an 80x25 grid of
 * (character, attribute) pairs. Each cell is 16 bits: the low byte is the
 * character code, the high byte is the foreground/background color pair.
 *
 * VoltraOS uses this buffer as its kernel log sink because it is available
 * the instant the kernel starts running -- before any graphics mode is set.
 * That means the very first printk() call in kernel_main() produces output
 * even if every subsequent subsystem fails to initialize.
 *
 * THE KLOG RING BUFFER additionally captures the last 64 formatted lines in
 * kernel memory so the crash handler can replay them to the display after a
 * panic. This is how the user sees the "last words" of the kernel.
 * ============================================================================
 */

#include "graphics.h"
#include "ports.h"
#include "string.h"

// ----------------------------------------------------------------------------
// VGA TEXT BUFFER STATE
// ----------------------------------------------------------------------------

static const size_t VGA_WIDTH = 80;
static const size_t VGA_HEIGHT = 25;
uint16_t* terminal_buffer;
size_t terminal_row;
size_t terminal_column;
uint8_t terminal_color;

// Framebuffer (graphics mode) state
static uint32_t* framebuffer = (uint32_t*) 0xFD000000;
static uint32_t screen_width = 1920;
static uint32_t screen_height = 1080;
static uint32_t pixels_per_scanline = 0;

// Default colors
#define BG_BLACK      0x00
#define FG_BLACK      0x00
#define FG_BLUE       0x09
#define FG_GREEN      0x0A
#define FG_CYAN       0x0B
#define FG_RED        0x0C
#define FG_MAGENTA    0x0D
#define FG_LIGHT_GREY 0x07
#define FG_YELLOW     0x0E
#define FG_WHITE      0x0F

klog_t kernel_log = { { 0 }, { 0 }, 0, 0, 0, 0, 0 };
static int klog_ready = 0;

static inline uint8_t entry_color(uint8_t fg, uint8_t bg) { return fg | (uint8_t)(bg << 4); }
static inline uint16_t vga_entry(unsigned char uc, uint8_t color) {
    return (uint16_t) uc | (uint16_t) color << 8;
}

// ----------------------------------------------------------------------------
// LOW-LEVEL TERMINAL PLUMBING
// ----------------------------------------------------------------------------

void terminal_setcursor(int x, int y) {
    uint16_t pos = (uint16_t)(y * VGA_WIDTH + x);
    outb(0x3D4, 0x0F);
    outb(0x3D5, (uint8_t)(pos & 0xFF));
    outb(0x3D4, 0x0E);
    outb(0x3D5, (uint8_t)((pos >> 8) & 0xFF));
}

void terminal_scroll(void) {
    for (size_t y = 1; y < VGA_HEIGHT; y++) {
        for (size_t x = 0; x < VGA_WIDTH; x++) {
            terminal_buffer[(y - 1) * VGA_WIDTH + x] = terminal_buffer[y * VGA_WIDTH + x];
        }
    }
    for (size_t x = 0; x < VGA_WIDTH; x++) {
        terminal_buffer[(VGA_HEIGHT - 1) * VGA_WIDTH + x] = vga_entry(' ', terminal_color);
    }
    terminal_row--;
}

void terminal_initialize(void) {
    terminal_row = 0;
    terminal_column = 0;
    terminal_color = entry_color(FG_LIGHT_GREY, BG_BLACK);
    terminal_buffer = (uint16_t*) 0xB8000;
    for (size_t y = 0; y < VGA_HEIGHT; y++) {
        for (size_t x = 0; x < VGA_WIDTH; x++) {
            terminal_buffer[y * VGA_WIDTH + x] = vga_entry(' ', terminal_color);
        }
    }
    klog_init();
}

void terminal_setcolor(uint8_t color) { terminal_color = color; }

void terminal_putentryat(char c, uint8_t color, size_t x, size_t y) {
    const size_t index = y * VGA_WIDTH + x;
    terminal_buffer[index] = vga_entry((unsigned char) c, color);
}

void terminal_putchar(char c) {
    if (c == '\n') {
        terminal_column = 0;
        if (++terminal_row == VGA_HEIGHT) terminal_scroll();
        terminal_setcursor(terminal_column, terminal_row);
        return;
    }
    if (c == '\r') { terminal_column = 0; return; }
    if (c == '\t') {
        terminal_column = (terminal_column + 4) & ~3;
        return;
    }
    // Handle other control chars silently
    if (c < 32) return;

    terminal_putentryat(c, terminal_color, terminal_column, terminal_row);
    if (++terminal_column == VGA_WIDTH) {
        terminal_column = 0;
        if (++terminal_row == VGA_HEIGHT) terminal_scroll();
    }
    terminal_setcursor(terminal_column, terminal_row);
}

void terminal_write(const char* data, size_t size) {
    for (size_t i = 0; i < size; i++) terminal_putchar(data[i]);
}

void console_write(const char* data, size_t size) { terminal_write(data, size); }
void console_putchar(char c) { terminal_putchar(c); }

void printf(const char* data) { terminal_write(data, strlen(data)); }

void print_hex(uint32_t num) {
    const char hex_chars[] = "0123456789ABCDEF";
    char buffer[11];
    buffer[0] = '0'; buffer[1] = 'x';
    for (int i = 7; i >= 0; i--) {
        buffer[i + 2] = hex_chars[num & 0xF];
        num >>= 4;
    }
    buffer[10] = '\0';
    printf(buffer);
}

void draw_ui_box(size_t x, size_t y, size_t width, size_t height, uint8_t color, const char* title) {
    for (size_t i = x + 1; i < x + width - 1; i++) {
        terminal_putentryat(205, color, i, y);
        terminal_putentryat(205, color, i, y + height - 1);
    }
    for (size_t i = y + 1; i < y + height - 1; i++) {
        terminal_putentryat(186, color, x, i);
        terminal_putentryat(187, color, x + width - 1, i);
    }
    terminal_putentryat(201, color, x, y);
    terminal_putentryat(187, color, x + width - 1, y);
    terminal_putentryat(200, color, x, y + height - 1);
    terminal_putentryat(188, color, x + width - 1, y + height - 1);

    size_t title_len = strlen(title);
    size_t title_x = x + (width - title_len) / 2;
    for (size_t i = 0; i < title_len; i++) {
        terminal_putentryat(title[i], entry_color(FG_WHITE, FG_BLUE), title_x + i, y);
    }
}

// ----------------------------------------------------------------------------
// KERNEL LOG RING BUFFER
// ----------------------------------------------------------------------------

void klog_init(void) {
    kernel_log.head = 0;
    kernel_log.count = 0;
    kernel_log.boot_count++;
    kernel_log.error_count = 0;
    kernel_log.warn_count = 0;
    klog_ready = 1;
}

static void klog_strcpy(char* dst, const char* src, size_t max) {
    size_t i = 0;
    while (i < max - 1 && src[i]) { dst[i] = src[i]; i++; }
    dst[i] = '\0';
}

void klog_record(const char* line, uint8_t level) {
    if (!klog_ready) return;
    klog_strcpy(kernel_log.lines[kernel_log.head], line, KLOG_LINE_SIZE);
    kernel_log.levels[kernel_log.head] = level;
    kernel_log.head = (kernel_log.head + 1) % KLOG_RING_SIZE;
    if (kernel_log.count < KLOG_RING_SIZE) kernel_log.count++;
    if (level == PRINTK_LEVEL_ERROR) kernel_log.error_count++;
    if (level == PRINTK_LEVEL_WARN) kernel_log.warn_count++;
}

const char* klog_get(uint32_t index) {
    if (index >= kernel_log.count) return NULL;
    uint32_t start = (kernel_log.head + KLOG_RING_SIZE - kernel_log.count) % KLOG_RING_SIZE;
    return kernel_log.lines[(start + index) % KLOG_RING_SIZE];
}

void klog_dump(void) {
    for (uint32_t i = 0; i < kernel_log.count; i++) {
        const char* line = klog_get(i);
        if (line) printf(line);
    }
}

void klog_clear(void) {
    kernel_log.head = 0;
    kernel_log.count = 0;
    kernel_log.error_count = 0;
    kernel_log.warn_count = 0;
}

uint32_t klog_error_count(void) { return kernel_log.error_count; }
uint32_t klog_warn_count(void) { return kernel_log.warn_count; }

// ----------------------------------------------------------------------------
// PRINTF-STYLE FORMATTER
// ----------------------------------------------------------------------------
//
// Supports: %s %c %d %i %u %x %X %p %% with flags: - (left), 0 (zero pad),
// width (digits), and length modifiers l / ll / h / z.
//
// The variadic arguments are pulled through a small register-save area since
// x86-32 System V / cdecl requires the caller to clean the stack, which is
// awkward inside a variadic helper. VoltraOS uses cdecl throughout, so the
// standard va_arg macros from <stdarg.h> work correctly here.
// ----------------------------------------------------------------------------

#include <stdarg.h>

static void kprint_str(const char* s) {
    if (!s) { printf("(null)"); return; }
    while (*s) terminal_putchar(*s++);
}

static void kprint_int(long value, unsigned int base, int is_signed, int upper, int width, int zero_pad, int left_align) {
    char tmp[24];
    int i = 0;
    int negative = 0;
    unsigned int uvalue;

    if (is_signed && value < 0) { negative = 1; uvalue = (unsigned int)(-value); }
    else uvalue = (unsigned int)value;

    if (uvalue == 0) tmp[i++] = '0';
    while (uvalue > 0) {
        int digit = (int)(uvalue % base);
        tmp[i++] = (char)(digit < 10 ? '0' + digit : (upper ? 'A' : 'a') + (digit - 10));
        uvalue /= base;
    }
    if (negative) tmp[i++] = '-';
    tmp[i] = '\0';

    int len = i;
    int padding = 0;
    char sign = tmp[i - 1];
    if (negative) { len--; sign = '-'; }

    padding = (width > len) ? (width - len) : 0;

    if (left_align) {
        if (negative) terminal_putchar('-');
        for (int k = 0; k < i - 1; k++) terminal_putchar(tmp[k]);
        for (int k = 0; k < padding; k++) terminal_putchar(' ');
    } else if (zero_pad) {
        if (negative) terminal_putchar('-');
        for (int k = 0; k < padding; k++) terminal_putchar('0');
        for (int k = 0; k < i - 1; k++) terminal_putchar(tmp[k]);
    } else {
        for (int k = 0; k < padding; k++) terminal_putchar(' ');
        if (negative) terminal_putchar('-');
        for (int k = 0; k < i - 1; k++) terminal_putchar(tmp[k]);
    }
    (void)sign;
}

static void kvsnprintf(char* out, size_t out_size, const char* fmt, va_list args) {
    size_t pos = 0;
    for (size_t i = 0; fmt[i] && pos + 1 < out_size; i++) {
        if (fmt[i] != '%') {
            out[pos++] = fmt[i];
            continue;
        }
        i++;
        if (fmt[i] == '\0') break;

        // Parse flags
        int left_align = 0, zero_pad = 0;
        while (fmt[i] == '-' || fmt[i] == '0') {
            if (fmt[i] == '-') left_align = 1; else zero_pad = 1;
            i++;
        }
        // Parse width
        int width = 0;
        while (fmt[i] >= '0' && fmt[i] <= '9') {
            width = width * 10 + (fmt[i] - '0');
            i++;
        }
        // Skip length modifiers
        while (fmt[i] == 'l' || fmt[i] == 'h' || fmt[i] == 'z' || fmt[i] == 'j' || fmt[i] == 't') i++;

        char spec = fmt[i];
        switch (spec) {
            case 'd': case 'i': {
                long v = va_arg(args, long);
                char buf[48];
                kprint_int(v, 10, 1, 0, width, zero_pad, left_align);
                (void)buf;
                break;
            }
            case 'u': {
                unsigned long v = va_arg(args, unsigned long);
                kprint_int((long)v, 10, 0, 0, width, zero_pad, left_align);
                break;
            }
            case 'x': {
                unsigned long v = va_arg(args, unsigned long);
                kprint_int((long)v, 16, 0, 0, width, zero_pad, left_align);
                break;
            }
            case 'X': {
                unsigned long v = va_arg(args, unsigned long);
                kprint_int((long)v, 16, 0, 1, width, zero_pad, left_align);
                break;
            }
            case 'p': {
                terminal_putchar('0'); terminal_putchar('x');
                unsigned long v = (unsigned long)va_arg(args, void*);
                kprint_int((long)v, 16, 0, 0, 8, 1, 0);
                break;
            }
            case 'c': {
                char c = (char)va_arg(args, int);
                terminal_putchar(c);
                break;
            }
            case 's': {
                const char* s = va_arg(args, const char*);
                kprint_str(s);
                break;
            }
            case '%': {
                terminal_putchar('%');
                break;
            }
            default: {
                terminal_putchar('%');
                terminal_putchar(spec);
                break;
            }
        }
    }
    out[pos] = '\0';
}

void kprintf(const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    kvsnprintf(NULL, 0, fmt, args);
    va_end(args);
}

void printk_color(uint8_t level, const char* fmt, ...) {
    char line[KLOG_LINE_SIZE];
    va_list args;
    va_start(args, fmt);
    kvsnprintf(line, KLOG_LINE_SIZE, fmt, args);
    va_end(args);

    uint8_t saved = terminal_color;
    terminal_color = level;
    klog_record(line, level);
    terminal_write(line, strlen(line));
    terminal_color = saved;
}

void printk(const char* fmt, ...) {
    char line[KLOG_LINE_SIZE];
    va_list args;
    va_start(args, fmt);
    kvsnprintf(line, KLOG_LINE_SIZE, fmt, args);
    va_end(args);

    klog_record(line, PRINTK_LEVEL_INFO);
    terminal_write(line, strlen(line));
}

// ----------------------------------------------------------------------------
// GRAPHICS ENGINE (Linear Framebuffer Mode)
// ----------------------------------------------------------------------------

void graphics_init(multiboot_info_t* mbd) {
    if (!mbd) return;
    screen_width = mbd->framebuffer_width;
    screen_height = mbd->framebuffer_height;
    pixels_per_scanline = mbd->framebuffer_pitch / 4;
    if (framebuffer == (uint32_t*) 0xFD000000) {
        framebuffer = (uint32_t*) mbd->framebuffer_addr;
    }
    clear_screen(COLOR_BLACK);
}

void put_pixel(uint32_t x, uint32_t y, uint32_t color) {
    if (x >= screen_width || y >= screen_height) return;
    framebuffer[y * pixels_per_scanline + x] = color;
}

void draw_rect(uint32_t x, uint32_t y, uint32_t width, uint32_t height, uint32_t color) {
    for (uint32_t j = 0; j < height; j++) {
        for (uint32_t i = 0; i < width; i++) {
            put_pixel(x + i, y + j, color);
        }
    }
}

void draw_alpha_rect(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t color, uint8_t alpha) {
    uint32_t a = (color >> 24) & 0xFF;
    if (a == 0) return;
    uint32_t factor = alpha;
    uint32_t bg_blend = 256 - factor;
    for (uint32_t j = 0; j < h; j++) {
        for (uint32_t i = 0; i < w; i++) {
            uint32_t px = x + i, py = y + j;
            if (px >= screen_width || py >= screen_height) continue;
            uint32_t idx = py * pixels_per_scanline + px;
            uint32_t bg = framebuffer[idx];
            uint32_t r = ((color & 0x00FF0000) * factor + (bg & 0x00FF0000) * bg_blend) >> 8;
            uint32_t g = ((color & 0x0000FF00) * factor + (bg & 0x0000FF00) * bg_blend) >> 8;
            uint32_t b = ((color & 0x000000FF) * factor + (bg & 0x000000FF) * bg_blend) >> 8;
            framebuffer[idx] = 0xFF000000 | (r & 0x00FF0000) | (g & 0x0000FF00) | (b & 0x000000FF);
        }
    }
}

void clear_screen(uint32_t color) {
    for (uint32_t y = 0; y < screen_height; y++) {
        for (uint32_t x = 0; x < screen_width; x++) {
            put_pixel(x, y, color);
        }
    }
}

void draw_gradient(uint32_t color_top, uint32_t color_bottom) {
    for (uint32_t y = 0; y < screen_height; y++) {
        uint32_t t = (screen_height == 0) ? 0 : (y * 255) / screen_height;
        uint32_t r = (((color_top >> 16) & 0xFF) * (255 - t) + ((color_bottom >> 16) & 0xFF) * t) / 255;
        uint32_t g = (((color_top >> 8) & 0xFF) * (255 - t) + ((color_bottom >> 8) & 0xFF) * t) / 255;
        uint32_t b = ((color_top & 0xFF) * (255 - t) + (color_bottom & 0xFF) * t) / 255;
        uint32_t c = 0xFF000000 | (r << 16) | (g << 8) | b;
        for (uint32_t x = 0; x < screen_width; x++) {
            put_pixel(x, y, c);
        }
    }
}

void draw_line(uint32_t x0, uint32_t y0, uint32_t x1, uint32_t y1, uint32_t color) {
    int dx = (int)(x1 > x0 ? x1 - x0 : x0 - x1);
    int dy = -(int)(y1 > y0 ? y1 - y0 : y0 - y1);
    int sx = x0 < x1 ? 1 : -1;
    int sy = y0 < y1 ? 1 : -1;
    int err = dx + dy;
    while (1) {
        put_pixel((uint32_t)x0, (uint32_t)y0, color);
        if (x0 == x1 && y0 == y1) break;
        int e2 = err * 2;
        if (e2 >= dy) { err += dy; x0 = (uint32_t)((int)x0 + sx); }
        if (e2 <= dx) { err += dx; y0 = (uint32_t)((int)y0 + sy); }
    }
}

void draw_circle(uint32_t cx, uint32_t cy, uint32_t radius, uint32_t color) {
    if (radius == 0) { put_pixel(cx, cy, color); return; }
    int x = (int)radius, y = 0, err = 1 - (int)radius;
    while (x >= y) {
        put_pixel(cx + (uint32_t)x, cy + (uint32_t)y, color);
        put_pixel(cx + (uint32_t)y, cy + (uint32_t)x, color);
        put_pixel(cx - (uint32_t)y, cy + (uint32_t)x, color);
        put_pixel(cx - (uint32_t)x, cy + (uint32_t)y, color);
        put_pixel(cx - (uint32_t)x, cy - (uint32_t)y, color);
        put_pixel(cx - (uint32_t)y, cy - (uint32_t)x, color);
        put_pixel(cx + (uint32_t)y, cy - (uint32_t)x, color);
        put_pixel(cx + (uint32_t)x, cy - (uint32_t)y, color);
        y++;
        if (err < 0) err += 2 * y + 1;
        else { x--; err += 2 * (y - x) + 1; }
    }
}

void draw_rounded_rect(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t radius, uint32_t color) {
    if (radius == 0) { draw_rect(x, y, w, h, color); return; }
    if (radius * 2 > w) radius = w / 2;
    if (radius * 2 > h) radius = h / 2;
    draw_rect(x + radius, y, w - 2 * radius, h, color);
    draw_rect(x, y + radius, radius, h - 2 * radius, color);
    draw_rect(x + w - radius, y + radius, radius, h - 2 * radius, color);
    draw_circle(x + radius, y + radius, radius, color);
    draw_circle(x + w - radius - 1, y + radius, radius, color);
    draw_circle(x + radius, y + h - radius - 1, radius, color);
    draw_circle(x + w - radius - 1, y + h - radius - 1, radius, color);
}

void draw_progress_bar(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t percent, uint32_t fg, uint32_t bg) {
    if (percent > 100) percent = 100;
    draw_rounded_rect(x, y, w, h, h / 2, bg);
    if (percent > 0) {
        uint32_t fw = (w * percent) / 100;
        if (fw < h) fw = h;
        draw_rounded_rect(x, y, fw, h, h / 2, fg);
    }
}

void draw_spinner(uint32_t cx, uint32_t cy, uint32_t radius, uint32_t frame, uint32_t color) {
    static const char* frames = "|/-\\";
    draw_circle(cx, cy, radius + 2, 0xFF101010);
    char c = frames[frame % 4];
    draw_char(c, cx - 4, cy - 8, color, 0);
}

void draw_wifi_bars(uint32_t x, uint32_t y, uint32_t strength, uint32_t color) {
    if (strength > 4) strength = 4;
    for (uint32_t i = 0; i < 4; i++) {
        uint32_t bh = 4 + i * 4;
        uint32_t c = (i < strength) ? color : 0xFF303030;
        draw_rect(x + i * 8, y + 20 - bh, 6, bh, c);
    }
}

void draw_battery_icon(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t percent, uint32_t color) {
    if (percent > 100) percent = 100;
    draw_rect(x, y, w, h, 0xFF303030);
    uint32_t fill = (w * percent) / 100;
    if (fill > 0) draw_rect(x + 2, y + 2, fill > w - 4 ? w - 4 : fill, h - 4, color);
    draw_rect(x + w, y + h / 3, 3, h / 3, 0xFF303030);
}

void draw_weather_icon(uint32_t x, uint32_t y, uint32_t scale, uint32_t weather_type) {
    switch (weather_type) {
        case 0: // clear
            draw_circle(x, y, 8 * scale, 0xFFFFD700);
            break;
        case 1: // cloud
            draw_circle(x, y, 6 * scale, 0xFFCCCCCC);
            draw_circle(x + 6 * scale, y, 5 * scale, 0xFFBBBBBB);
            draw_rect(x - 4 * scale, y, 12 * scale, 4 * scale, 0xFFAAAAAA);
            break;
        case 2: // rain
            for (uint32_t i = 0; i < 3; i++)
                draw_line(x - 2 * scale + i * 3 * scale, y + 6 * scale,
                          x - 4 * scale + i * 3 * scale, y + 10 * scale, 0xFF4488CC);
            break;
        case 3: // snow
            for (uint32_t i = 0; i < 3; i++)
                draw_circle(x - 2 * scale + i * 3 * scale, y + 8 * scale, scale, 0xFFFFFFFF);
            break;
        case 4: // thunderstorm
            draw_circle(x, y - 2 * scale, 6 * scale, 0xFF888888);
            draw_line(x, y + 4 * scale, x - 2 * scale, y + 8 * scale, 0xFFFFD700);
            draw_line(x - 2 * scale, y + 8 * scale, x + scale, y + 8 * scale, 0xFFFFD700);
            draw_line(x + scale, y + 8 * scale, x - 2 * scale, y + 12 * scale, 0xFFFFD700);
            break;
        default:
            draw_circle(x, y, 6 * scale, 0xFFCCCCCC);
            break;
    }
}

uint32_t get_screen_width(void) { return screen_width; }
uint32_t get_screen_height(void) { return screen_height; }
uint32_t get_framebuffer_pitch(void) { return pixels_per_scanline; }
void* get_framebuffer(void) { return (void*) framebuffer; }

void draw_string_centered(const char* str, uint32_t y, uint32_t fg, uint32_t bg, uint32_t scale) {
    uint32_t len = 0;
    while (str[len]) len++;
    uint32_t char_w = 8 * scale;
    uint32_t total = len * char_w;
    uint32_t x = (screen_width > total) ? (screen_width - total) / 2 : 0;
    draw_string_scaled(str, x, y, fg, bg, scale);
}

/* --- Font drawing lives in font.c --- */
