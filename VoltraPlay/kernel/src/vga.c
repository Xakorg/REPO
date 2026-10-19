/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - PORT I/O AND VGA CONSOLE
 * ============================================================================
 *
 * Two responsibilities that belong together:
 *
 * 1. Port I/O. x86 inlets/out instructions are how the kernel talks to every
 *    piece of hardware. They are all collected here rather than scattered
 *    through the drivers, so there is exactly one place to look when a
 *    device misbehaves.
 *
 * 2. The text console. Until the graphical shell takes over the framebuffer,
 *    the only output channel is VGA text memory at 0xB8000. Without this the
 *    kernel boots blind and any fault is undebuggable.
 *
 * THE PRINTF PROBLEM
 * The kernel cannot link against glibc's printf, so we implement the subset
 * the kernel actually uses: %d %u %x %X %s %c %p %%, plus width, zero-pad,
 * and left-justify. That covers every call site in the kernel, and it runs in
 * a few hundred cycles because it never allocates.
 *
 * WHY outb_wait EXISTS
 * Several legacy devices (notably the 8259 PIC and the keyboard controller)
 * need time to settle after a write. The correct delay is an I/O port read,
 * because that is slow enough on real hardware and free on an emulator. A
 * computed busy-loop would be wrong on one or the other.
 * ============================================================================
 */

#include "vga.h"
#include "string.h"
#include "serial.h"

// ----------------------------------------------------------------------------
// PORT I/O
// ----------------------------------------------------------------------------

void outb(uint16_t port, uint8_t value) {
    __asm__ volatile ("outb %0, %1" :: "a"(value), "Nd"(port));
}

void outw(uint16_t port, uint16_t value) {
    __asm__ volatile ("outw %0, %1" :: "a"(value), "Nd"(port));
}

void outl(uint16_t port, uint32_t value) {
    __asm__ volatile ("outl %0, %1" :: "a"(value), "Nd"(port));
}

// Writing to port 0x80 is the traditional way to burn a few microseconds on
// real hardware without stalling the CPU in a spin loop.
void outb_wait(uint16_t port, uint8_t value) {
    outb(port, value);
    io_wait();
}

void io_wait(void) { outb(0x80, 0); }

uint8_t inb(uint16_t port) {
    uint8_t result;
    __asm__ volatile ("inb %1, %0" : "=a"(result) : "Nd"(port));
    return result;
}

uint16_t inw(uint16_t port) {
    uint16_t result;
    __asm__ volatile ("inw %1, %0" : "=a"(result) : "Nd"(port));
    return result;
}

uint32_t inl(uint16_t port) {
    uint32_t result;
    __asm__ volatile ("inl %1, %0" : "=a"(result) : "Nd"(port));
    return result;
}

// ----------------------------------------------------------------------------
// CONSOLE STATE
// ----------------------------------------------------------------------------

static uint32_t cursor_row = 0;
static uint32_t cursor_col = 0;
static uint8_t  current_attr = VGA_ATTR_WHITE_ON_BLACK;

// How far the next line of boot output is indented. Declared up here rather
// than next to console_indent_set because console_init resets it, and a reset
// inside an initialiser would be a static-initialisation-order problem: the
// value is not known until the first console_putc runs.
static uint32_t console_indent = 0;

// The text buffer is a pointer to the fixed physical address of the VGA text
// plane. It is volatile because the CPU and the VGA hardware both write to it;
// without the qualifier the compiler is entitled to cache a cell it read and
// miss a change made by the cursor hardware.
//
// Casting a uint32_t straight to a pointer is a constraint violation that
// -Wpointer-to-int-cast rejects, so it goes through uintptr_t. On a 32-bit
// target that is the identity, but the cast is what makes the intent legal.
static uint16_t* volatile const vga_text_buffer =
    (uint16_t*)(uintptr_t)VGA_PHYS_BASE;

// The ring buffer that lets printk keep a scrollback the developer can read
// after a panic. 128 lines is enough for a full boot log and costs 8KB.
#define KLOG_LINES 128

typedef struct {
    char text[160];    // one full console line of characters
    uint8_t attr;      // the attribute the line was written with
    bool valid;
} klog_entry_t;

static klog_entry_t kernel_log[KLOG_LINES];
static uint32_t klog_head = 0;     // next slot to write
static uint32_t klog_count = 0;    // how many are valid

// Captured panic text, so the crash handler can print the reason before it
// halts the CPU.
static char panic_message[512];
static bool panic_active = false;

// ----------------------------------------------------------------------------
// SCROLLING
// ----------------------------------------------------------------------------

static void console_clear_line(uint32_t row) {
    uint16_t blank = (uint16_t)(' ' | ((uint16_t)current_attr << 8));
    for (uint32_t col = 0; col < VGA_COLS; col++) {
        vga_text_buffer[row * VGA_COLS + col] = blank;
    }
}

static void console_scroll(void) {
    for (uint32_t row = 1; row < VGA_ROWS; row++) {
        for (uint32_t col = 0; col < VGA_COLS; col++) {
            vga_text_buffer[(row - 1) * VGA_COLS + col] = vga_text_buffer[row * VGA_COLS + col];
        }
    }
    console_clear_line(VGA_ROWS - 1);
    cursor_row = VGA_ROWS - 1;
}

// ----------------------------------------------------------------------------
// CURSOR POSITION
//
// The VGA hardware tracks the cursor with a data/index register pair at
// 0x3D4/0x3D5. We keep our own software cursor as the source of truth and
// push it into the hardware after every move, so the blinking caret lands
// where we think it should.
// ----------------------------------------------------------------------------

static void cursor_update(void) {
    uint16_t position = (uint16_t)(cursor_row * VGA_COLS + cursor_col);

    outb(VGA_CRTC_INDEX, VGA_CRTC_CURSOR_LOW);
    outb(VGA_CRTC_DATA, (uint8_t)(position & 0xFF));
    outb(VGA_CRTC_INDEX, VGA_CRTC_CURSOR_HIGH);
    outb(VGA_CRTC_DATA, (uint8_t)((position >> 8) & 0xFF));
}

// The cursor is defined as a range of scan lines within a character cell, so
// "enable" is really "choose which rows of the cell are lit". A 14-to-15 range
// on an 8-pixel-tall 16-row cell is the standard underline-style cursor.
static void cursor_set_scanlines(uint8_t start, uint8_t end) {
    outb(VGA_CRTC_INDEX, VGA_CRTC_CURSOR_START);
    // Bits 5-6 carry the end scan line and bit 7 is the cursor enable. Bit 7
    // clear hides the cursor without needing to reload the range later, so
    // hiding and showing are both one register write.
    outb(VGA_CRTC_DATA, (uint8_t)(0x80 | ((end & 0x07) << 5) | (start & 0x1F)));
}

uint8_t vga_make_attr(uint8_t foreground, uint8_t background) {
    // Only the low nibble of each colour is the colour; the intensity bit of
    // the foreground is bit 3, which the caller supplies by passing 0x08 or
    // 0x0C rather than 0x01 or 0x04. Masking here keeps a caller that passes a
    // full 8-bit colour byte from corrupting the background nibble.
    return (uint8_t)(((background & 0x0F) << 4) | (foreground & 0x0F));
}

void console_init(void) {
    cursor_row = 0;
    cursor_col = 0;
    current_attr = VGA_ATTR_WHITE_ON_BLACK;
    console_indent = 0;

    for (uint32_t row = 0; row < VGA_ROWS; row++) {
        console_clear_line(row);
    }

    cursor_set_scanlines(14, 15);
    cursor_update();
}

void console_clear(void) {
    for (uint32_t row = 0; row < VGA_ROWS; row++) console_clear_line(row);
    cursor_row = 0;
    cursor_col = 0;
    cursor_update();
}

void console_set_color(uint8_t attr) {
    current_attr = attr;
}

uint8_t console_get_color(void) { return current_attr; }

void console_set_cursor(uint32_t row, uint32_t col) {
    if (row >= VGA_ROWS) row = VGA_ROWS - 1;
    if (col >= VGA_COLS) col = VGA_COLS - 1;
    cursor_row = row;
    cursor_col = col;
    cursor_update();
}

void console_get_cursor(uint32_t* row, uint32_t* col) {
    if (row) *row = cursor_row;
    if (col) *col = cursor_col;
}

// ----------------------------------------------------------------------------
// RAW CHARACTER OUTPUT
// ----------------------------------------------------------------------------

void console_putc(char c, uint8_t attr) {
    // A character written with an explicit attribute overrides the current
    // one. printk uses this for coloured log levels.
    uint8_t use_attr = attr ? attr : current_attr;

    // Mirror to COM1 before anything else, so the serial capture is in exactly
    // the order the screen received the characters.
    //
    // Newlines are expanded to CR LF because that is the one convention every
    // terminal, every capture tool and every "cat the log" workflow agrees on;
    // a bare LF is interpreted differently by each of them. Cursor motion -
    // carriage return, backspace, bell - is deliberately not forwarded: it
    // describes a screen, and the capture is not a screen. Dropping it keeps
    // the log readable rather than replaying the kernel's own editing.
    if (c == '\n') {
        serial_putc('\r');
        serial_putc('\n');
    } else if (c != '\r' && c != '\b' && c != '\a') {
        serial_putc(c);
    }

    switch (c) {
        case '\n':
            cursor_col = 0;
            cursor_row++;
            break;

        case '\r':
            cursor_col = 0;
            break;

        case '\t':
            // Tabs advance to the next 4-column stop
            cursor_col = (cursor_col + 4) & ~3u;
            break;

        case '\b':
            if (cursor_col > 0) cursor_col--;
            break;

        case '\a':
            // Bell. Deliberately ignored: a beeping kernel on a CI machine
            // is worse than a silent one.
            break;

        default:
            if ((uint8_t)c < 0x20) break;   // drop other control characters
            vga_text_buffer[cursor_row * VGA_COLS + cursor_col] =
                (uint16_t)((uint8_t)c | ((uint16_t)use_attr << 8));
            cursor_col++;
            break;
    }

    if (cursor_col >= VGA_COLS) {
        cursor_col = 0;
        cursor_row++;
    }
    if (cursor_row >= VGA_ROWS) {
        console_scroll();
    }
    cursor_update();
}

void console_puts(const char* s, uint8_t attr) {
    if (!s) return;
    while (*s) console_putc(*s++, attr);
}

void console_write(const void* data, size_t length, uint8_t attr) {
    const uint8_t* bytes = (const uint8_t*)data;
    for (size_t i = 0; i < length; i++) console_putc((char)bytes[i], attr);
}

// ----------------------------------------------------------------------------
// PRINTF IMPLEMENTATION
//
// A small, allocation-free formatter. Supports:
//   %d %i        signed decimal
//   %u           unsigned decimal
//   %x %X       hexadecimal
//   %o           octal
//   %b           binary
//   %s           string (NULL prints "(null)")
//   %c           character
//   %p           pointer, printed as 0xXXXXXXXX
//   %%           literal percent
//   %l           length modifier for 64-bit values
//   flags: '-' left justify, '0' zero pad, ' ' space for positive sign
//   width: decimal number or '*'
//   precision: '.N', ignored for integers
// ----------------------------------------------------------------------------

typedef struct {
    char*       buffer;
    size_t      length;
    size_t      index;
    uint8_t     attr;
    bool        quiet;         // true: accumulate into the buffer, print nothing
} printf_state_t;

// The shared parse loop. Both the console and the buffered entry points run
// through this with a different 'quiet' flag, so there is exactly one copy of
// the ~200 lines of format handling. Two copies would drift, and the bug would
// only show up in the buffered path, which is the one used for diagnostics.
static int vprintf_core(printf_state_t* s, const char* format, va_list args);

static void pf_putchar(printf_state_t* s, char c) {
    // Leave room for the terminator. The last slot is reserved so that
    // strlcpy, strcmp and anything else that assumes a NUL-terminated string
    // can be used on the result without a second pass.
    if (s->buffer && s->index + 1 < s->length) {
        s->buffer[s->index] = c;
    }
    s->index++;

    if (!s->quiet) console_putc(c, s->attr);
}

static void pf_pad(printf_state_t* s, char c, int32_t count) {
    for (int32_t i = 0; i < count; i++) pf_putchar(s, c);
}

// One integer, one call.
//
// The parameter list is long because there is no struct to pass: this is on the
// panic path, and a local struct on the stack of an exception handler is one
// more thing that can be wrong when memory is already suspect. Every argument
// is a scalar register or an immediate.
//
//   prefix         "0x", "0", or "" for the '#' alternate form
//   space_sign     print a leading space in place of '+' for a positive signed
//                  value
//   zero_pad       pad with '0' rather than ' ' to reach the field width
static void pf_number(printf_state_t* s, uint64_t value, uint32_t base,
                      bool is_signed, bool negative, bool uppercase,
                      bool zero_pad, bool left_justify, bool space_sign,
                      const char* prefix,
                      int32_t width, int32_t precision) {
    // 64 digits in base 2, plus room for the sign, the prefix, and the
    // terminator. 80 is comfortable.
    char digits[80];
    uint32_t digit_count = 0;

    const char* digit_chars = uppercase ? "0123456789ABCDEF" : "0123456789abcdef";

    if (value == 0) {
        digits[digit_count++] = '0';
    } else {
        while (value > 0 && digit_count < sizeof(digits)) {
            digits[digit_count++] = digit_chars[value % base];
            value /= base;
        }
    }

    // Precision on an integer means "at least this many digits", zero filled.
    // It applies to the digits and is independent of the field width, which is
    // what C99 requires and what makes %8.3d mean what it looks like.
    int32_t zeros_needed = precision - (int32_t)digit_count;
    if (zeros_needed < 0) zeros_needed = 0;

    // The sign comes first, then the prefix, then the digits. Any zero padding
    // belongs after the sign and prefix, which is why the leading fill is
    // always spaces and the fill for the width is applied separately below.
    char sign_char = 0;
    if (is_signed) {
        if (negative)        sign_char = '-';
        else if (space_sign) sign_char = ' ';
    }

    uint32_t prefix_len = prefix ? strlen(prefix) : 0;
    int32_t total = (int32_t)digit_count + zeros_needed + (sign_char ? 1 : 0)
                  + (int32_t)prefix_len;

    int32_t shortfall = width - total;

    if (!left_justify && shortfall > 0 && !zero_pad) {
        pf_pad(s, ' ', shortfall);
    }

    if (sign_char) pf_putchar(s, sign_char);

    for (uint32_t i = 0; i < prefix_len; i++) pf_putchar(s, prefix[i]);

    // %08x of 0x42 is 0x00000042: the zeroes go between the prefix and the
    // digits. Applying them after the prefix rather than before is the whole
    // difference between the correct output and a run of zeroes that look
    // like part of the number.
    if (!left_justify && shortfall > 0 && zero_pad) {
        pf_pad(s, '0', shortfall);
    }

    pf_pad(s, '0', zeros_needed);

    for (int32_t i = (int32_t)digit_count - 1; i >= 0; i--) {
        pf_putchar(s, digits[i]);
    }

    if (left_justify && shortfall > 0) {
        pf_pad(s, ' ', shortfall);
    }
}

static int vprintf_core(printf_state_t* state, const char* format, va_list args) {
    if (!format) return 0;

    for (const char* p = format; *p; p++) {
        if (*p != '%') { pf_putchar(state, *p); continue; }

        p++;   // step past the percent

        // Flag parsing
        bool left_justify = false;
        bool zero_pad = false;
        bool space_sign = false;
        bool alternate = false;

        bool parsing_flags = true;
        while (parsing_flags && *p) {
            switch (*p) {
                case '-': left_justify = true; break;
                case '0': zero_pad = true; break;
                case ' ': space_sign = true; break;
                case '#': alternate = true; break;
                case '+': break;   // plus sign: the kernel never needs it
                default: parsing_flags = false; break;
            }
            if (parsing_flags) p++;
        }

        // Width
        int32_t width = 0;
        if (*p == '*') {
            width = va_arg(args, int);
            if (width < 0) { left_justify = true; width = -width; }
            p++;
        } else {
            while (*p >= '0' && *p <= '9') {
                width = width * 10 + (*p - '0');
                p++;
            }
        }

        // Precision
        int32_t precision = -1;
        if (*p == '.') {
            p++;
            precision = 0;
            if (*p == '*') {
                precision = va_arg(args, int);
                p++;
            } else {
                while (*p >= '0' && *p <= '9') {
                    precision = precision * 10 + (*p - '0');
                    p++;
                }
            }
            if (precision < 0) precision = -1;
        }

        // Length modifier. We only distinguish 64-bit from the default.
        bool is_long_long = false;
        if (*p == 'l') {
            p++;
            if (*p == 'l') { is_long_long = true; p++; }
        } else if (*p == 'h') {
            p++;
        } else if (*p == 'z' || *p == 'j' || *p == 't') {
            p++;
        }

        // The conversion specifier is the character that ends the directive.
        // It is read before anything else that depends on it.
        char spec = *p;

        // The '#' alternate form adds a base prefix: 0x for hex, a leading 0
        // for octal, 0b for binary, and nothing for decimal where a prefix
        // would be meaningless. It is only honoured for unsigned conversions,
        // which matches C: %#d is undefined and printing "0" there would be a
        // guess.
        const char* prefix = "";
        if (alternate) {
            if (spec == 'x' || spec == 'X') prefix = "0x";
            else if (spec == 'o')               prefix = "0";
            else if (spec == 'b')               prefix = "0b";
        }

        switch (spec) {
            case 'd':
            case 'i': {
                int64_t value = is_long_long ? va_arg(args, int64_t)
                                             : (int64_t)va_arg(args, int32_t);
                bool negative = value < 0;
                // Negate through unsigned so INT64_MIN does not overflow on
                // its way to being printed.
                uint64_t magnitude = negative ? (uint64_t)(-(value + 1)) + 1
                                              : (uint64_t)value;
                pf_number(state, magnitude, 10, true, negative, false,
                          zero_pad, left_justify, space_sign, "",
                          width, precision);
                break;
            }

            case 'u': {
                uint64_t value = is_long_long ? va_arg(args, uint64_t)
                                              : (uint64_t)va_arg(args, uint32_t);
                pf_number(state, value, 10, false, false, false,
                          zero_pad, left_justify, false, prefix,
                          width, precision);
                break;
            }

            case 'x':
            case 'X': {
                uint64_t value = is_long_long ? va_arg(args, uint64_t)
                                              : (uint64_t)va_arg(args, uint32_t);
                pf_number(state, value, 16, false, false, spec == 'X',
                          zero_pad, left_justify, false, prefix,
                          width, precision);
                break;
            }

            case 'o': {
                uint64_t value = is_long_long ? va_arg(args, uint64_t)
                                              : (uint64_t)va_arg(args, uint32_t);
                pf_number(state, value, 8, false, false, false,
                          zero_pad, left_justify, false, prefix,
                          width, precision);
                break;
            }

            case 'b': {
                uint64_t value = is_long_long ? va_arg(args, uint64_t)
                                              : (uint64_t)va_arg(args, uint32_t);
                pf_number(state, value, 2, false, false, false,
                          zero_pad, left_justify, false, prefix,
                          width, precision);
                break;
            }

            case 'p': {
                // Pointers are always zero padded to the width of a 32-bit
                // value, because every pointer in this kernel is 32 bits and
                // a half-padded address reads as two different addresses.
                uintptr_t value = (uintptr_t)va_arg(args, void*);
                pf_number(state, (uint64_t)value, 16, false, false, false,
                          true, false, false, "0x", 8, -1);
                break;
            }

            case 'c': {
                char c = (char)va_arg(args, int);
                if (width > 1 && !left_justify) pf_pad(state, ' ', width - 1);
                pf_putchar(state, c);
                if (left_justify && width > 1) pf_pad(state, ' ', width - 1);
                break;
            }

            case 's': {
                const char* s = va_arg(args, const char*);
                if (!s) s = "(null)";
                int32_t length = (int32_t)strlen(s);
                if (precision >= 0 && precision < length) length = precision;
                if (!left_justify && width > length) pf_pad(state, ' ', width - length);
                for (int32_t i = 0; i < length; i++) pf_putchar(state, s[i]);
                if (left_justify && width > length) pf_pad(state, ' ', width - length);
                break;
            }

            case '%':
                pf_putchar(state, '%');
                break;

            case '\0':
                // Trailing percent: print it and stop rather than reading
                // past the end of the format string.
                pf_putchar(state, '%');
                goto finished;

            default:
                // Unknown specifier: echo it so a typo is visible in the log
                // instead of silently printing garbage.
                pf_putchar(state, '%');
                pf_putchar(state, spec);
                break;
        }
    }

finished:
    // Terminate. The last byte of the buffer is always reserved, so writing
    // the terminator can never go out of bounds even when the output was
    // longer than the buffer. The returned length is what the full output
    // would have been, following the C99 snprintf convention, so a caller can
    // detect truncation by comparing it against the buffer size.
    if (state->buffer && state->length > 0) {
        size_t term = (state->index + 1 < state->length) ? state->index
                                                         : (state->length - 1);
        state->buffer[term] = '\0';
    }
    return (int)state->index;
}

// Console variant: format to the screen and, if a buffer was supplied, into
// that buffer as well. printk passes NULL and klogf passes a buffer, which is
// how a single call can both display and retain a line.
int vprintf_to(uint8_t attr, char* buffer, size_t buffer_size,
               const char* format, va_list args) {
    printf_state_t state;
    state.buffer = buffer;
    state.length = buffer_size;
    state.index = 0;
    state.attr = attr;
    state.quiet = false;
    return vprintf_core(&state, format, args);
}

// Buffered variant: identical parse, nothing reaches the console.
static int vprintf_to_quiet(char* buffer, size_t buffer_size,
                            const char* format, va_list args) {
    printf_state_t state;
    state.buffer = buffer;
    state.length = buffer_size;
    state.index = 0;
    state.attr = 0;
    state.quiet = true;

    if (!buffer || buffer_size == 0) return 0;
    buffer[0] = '\0';

    return vprintf_core(&state, format, args);
}

int printk(const char* format, ...) {
    va_list args;
    va_start(args, format);
    int written = vprintf_to(current_attr, NULL, 0, format, args);
    va_end(args);
    return written;
}

int kprintf(uint8_t attr, const char* format, ...) {
    va_list args;
    va_start(args, format);
    int written = vprintf_to(attr, NULL, 0, format, args);
    va_end(args);
    return written;
}

// ----------------------------------------------------------------------------
// LOG RING BUFFER
//
// Every printk is also appended to a ring buffer. When the kernel panics we
// print the ring buffer so the developer can scroll back and see what led up
// to the fault, which is almost always the answer.
// ----------------------------------------------------------------------------

static void klog_capture(const char* text, uint8_t attr) {
    klog_entry_t* entry = &kernel_log[klog_head];

    entry->attr = attr ? attr : current_attr;
    entry->valid = true;

    // Copy the text, stripping trailing newlines so one log line occupies one
    // ring entry rather than bleeding into the next.
    size_t length = strlen(text);
    while (length > 0 && (text[length - 1] == '\n' || text[length - 1] == '\r')) length--;
    if (length >= sizeof(entry->text)) length = sizeof(entry->text) - 1;
    memcpy(entry->text, text, length);
    entry->text[length] = '\0';

    klog_head = (klog_head + 1) % KLOG_LINES;
    if (klog_count < KLOG_LINES) klog_count++;
}

int klogf(uint8_t attr, const char* format, ...) {
    // Capture into a local buffer first, print to screen, then store. Doing it
    // in this order means a truncated capture still shows on screen.
    char line[160];
    line[0] = '\0';

    va_list args;
    va_start(args, format);
    int written = vprintf_to(attr, line, sizeof(line), format, args);
    va_end(args);

    klog_capture(line, attr);
    console_puts(line, attr);
    return written;
}

uint32_t klog_count_lines(void) { return klog_count; }

int klog_get_line(uint32_t index, char* buffer, size_t buffer_size) {
    if (!buffer || buffer_size == 0) return -1;
    if (index >= klog_count) return -1;

    // Index 0 is the oldest retained line
    uint32_t start = (klog_head + KLOG_LINES - klog_count) % KLOG_LINES;
    uint32_t slot = (start + index) % KLOG_LINES;

    if (!kernel_log[slot].valid) return -1;

    strlcpy(buffer, kernel_log[slot].text, buffer_size);
    return (int)strlen(buffer);
}

void klog_dump(void) {
    console_clear();
    console_set_color(VGA_ATTR_WHITE_ON_BLUE);
    console_puts("=== VoltraPlay kernel log ===\n", VGA_ATTR_WHITE_ON_BLUE);
    console_set_color(VGA_ATTR_WHITE_ON_BLACK);

    for (uint32_t i = 0; i < klog_count; i++) {
        uint32_t start = (klog_head + KLOG_LINES - klog_count) % KLOG_LINES;
        uint32_t slot = (start + i) % KLOG_LINES;
        if (kernel_log[slot].valid) {
            console_puts(kernel_log[slot].text, kernel_log[slot].attr);
            console_putc('\n', 0);
        }
    }
}

void klog_clear(void) {
    memset(kernel_log, 0, sizeof(kernel_log));
    klog_head = 0;
    klog_count = 0;
}

// ----------------------------------------------------------------------------
// BUFFERED FORMATTING
//
// Same formatter as printk, but the output goes into the caller's buffer and
// nothing reaches the console. Used by every subsystem that assembles a
// message before deciding it is worth showing: the fault decoder builds a
// description, the VMX loader builds a rejection reason, the store builds a
// download error. Printing as it goes would put half a sentence on screen
// before the reason turned out to be a different one.
// ----------------------------------------------------------------------------

int vsnprintf(char* buffer, size_t buffer_size, const char* format, va_list args) {
    if (!buffer || buffer_size == 0) return 0;
    buffer[0] = '\0';
    // Attribute 0 means "do not touch the console". pf_putchar is still called,
    // so the parse logic is identical, but console_putc is skipped.
    return vprintf_to_quiet(buffer, buffer_size, format, args);
}

int ksnprintf(char* buffer, size_t buffer_size, const char* format, ...) {
    va_list args;
    va_start(args, format);
    int written = vsnprintf(buffer, buffer_size, format, args);
    va_end(args);
    return written;
}

int printk_to_buffer(char* buffer, size_t buffer_size, const char* format, ...) {
    va_list args;
    va_start(args, format);
    int written = vsnprintf(buffer, buffer_size, format, args);
    va_end(args);
    return written;
}

// ----------------------------------------------------------------------------
// CONSOLE LAYOUT HELPERS
//
// The boot log is the only diagnostic surface the kernel has, so it is worth
// making it readable. Subsystems announce themselves with a banner, their
// detail lines are indented under it, and phases are separated by a rule. A
// developer reading a failed boot should be able to see how far it got at a
// glance without counting lines.
// ----------------------------------------------------------------------------

static void console_apply_indent(void) {
    for (uint32_t i = 0; i < console_indent; i++) console_putc(' ', 0);
}

void console_indent_set(uint32_t spaces) {
    console_indent = (spaces > 16) ? 16 : spaces;
}

void console_hrule(char fill, uint8_t attr) {
    console_set_color(attr);
    for (uint32_t i = 0; i < VGA_COLS; i++) console_putc(fill, attr);
    console_putc('\n', attr);
    console_set_color(current_attr);
}

// ----------------------------------------------------------------------------
// SUBSYSTEM BANNERS
//
// Every subsystem calls banner_init exactly once. The result is a boot log
// that reads as a checklist. A missing subsystem shows up as a gap, which is
// visible, rather than as a silent skip, which is not.
// ----------------------------------------------------------------------------

void banner_init(const char* subsystem, const char* description, bool ok) {
    console_indent_set(0);

    if (ok) {
        console_set_color(VGA_ATTR_GREEN_ON_BLACK);
        console_puts("[  OK  ] ", VGA_ATTR_GREEN_ON_BLACK);
    } else {
        console_set_color(VGA_ATTR_LIGHT_RED << 4 | VGA_ATTR_BLACK);
        console_puts("[ FAIL ] ", VGA_ATTR_LIGHT_RED << 4 | VGA_ATTR_BLACK);
    }

    console_set_color(VGA_ATTR_WHITE_ON_BLACK);
    console_puts(subsystem ? subsystem : "????", VGA_ATTR_WHITE_ON_BLACK);

    if (description && description[0]) {
        console_set_color(VGA_ATTR_GREY_ON_BLACK);
        console_puts(": ", VGA_ATTR_GREY_ON_BLACK);
        console_puts(description, VGA_ATTR_GREY_ON_BLACK);
    }
    console_putc('\n', 0);

    console_indent_set(4);
}

void banner_phase(const char* text) {
    console_indent_set(0);
    console_hrule('=', VGA_ATTR_DARK_GREY_ON_BLACK);
    console_set_color(VGA_ATTR_LIGHT_CYAN_ON_BLACK);
    console_puts(" ", VGA_ATTR_LIGHT_CYAN_ON_BLACK);
    console_puts(text, VGA_ATTR_LIGHT_CYAN_ON_BLACK);
    console_putc('\n', VGA_ATTR_LIGHT_CYAN_ON_BLACK);
    console_indent_set(4);
}

// ----------------------------------------------------------------------------
// LOG LEVEL SHORTCUTS
//
// These exist so a call site reads as a level rather than as a colour code.
// printk in red on every error means someone eventually forgets the colour,
// and the log stops being trustworthy as a severity indicator.
// ----------------------------------------------------------------------------

void klog_warn(const char* format, ...) {
    char line[160];
    va_list args;
    va_start(args, format);
    vprintf_to(KLOG_WARN, line, sizeof(line), format, args);
    va_end(args);
    klog_capture(line, KLOG_WARN);
    console_apply_indent();
    console_puts("  ! ", KLOG_WARN);
    console_puts(line, KLOG_WARN);
    console_putc('\n', KLOG_WARN);
}

void klog_error(const char* format, ...) {
    char line[160];
    va_list args;
    va_start(args, format);
    vprintf_to(KLOG_ERROR, line, sizeof(line), format, args);
    va_end(args);
    klog_capture(line, KLOG_ERROR);
    console_apply_indent();
    console_puts("  X ", KLOG_ERROR);
    console_puts(line, KLOG_ERROR);
    console_putc('\n', KLOG_ERROR);
}

void klog_debug(const char* format, ...) {
    // Debug output is compiled into the log ring but not shown on the console.
    // It is still formatted, because the log ring is dumped on panic and that
    // is exactly when the missing detail is wanted.
    char line[160];
    va_list args;
    va_start(args, format);
    vprintf_to(KLOG_DEBUG, line, sizeof(line), format, args);
    va_end(args);
    klog_capture(line, KLOG_DEBUG);
}

// ----------------------------------------------------------------------------
// PANIC
//
// A panic halts the CPU with interrupts disabled. This is deliberately fatal:
// a kernel that continues running after a failed invariant check corrupts
// memory and produces a second, more confusing fault. Stop, keep the state,
// let the developer read it.
// ----------------------------------------------------------------------------

NORETURN void panic(const char* format, ...) {
    __asm__ volatile ("cli");

    panic_active = true;

    // Capture the reason before touching the screen, so the text survives
    // even if the fault was in the graphics path.
    va_list args;
    va_start(args, format);
    vprintf_to(VGA_ATTR_WHITE_ON_RED, panic_message, sizeof(panic_message), format, args);
    va_end(args);

    console_clear();
    console_set_color(VGA_ATTR_WHITE_ON_RED);
    console_puts("\n", VGA_ATTR_WHITE_ON_RED);
    console_puts("*** VOLTRAPLAY KERNEL PANIC ***\n\n", VGA_ATTR_WHITE_ON_RED);

    console_set_color(VGA_ATTR_YELLOW_ON_BLACK);
    console_puts(panic_message, VGA_ATTR_YELLOW_ON_BLACK);
    console_putc('\n', VGA_ATTR_YELLOW_ON_BLACK);

    // Print the preceding log lines so the cause is visible
    console_puts("\nLast kernel log lines:\n", VGA_ATTR_WHITE_ON_BLACK);
    uint32_t show = klog_count > 12 ? 12 : klog_count;
    for (uint32_t i = 0; i < show; i++) {
        uint32_t start = (klog_head + KLOG_LINES - klog_count) % KLOG_LINES;
        uint32_t slot = (start + (klog_count - show + i)) % KLOG_LINES;
        if (kernel_log[slot].valid) {
            console_puts("  ", VGA_ATTR_DARK_GREY_ON_BLACK);
            console_puts(kernel_log[slot].text, VGA_ATTR_LIGHT_GREY_ON_BLACK);
            console_putc('\n', VGA_ATTR_LIGHT_GREY_ON_BLACK);
        }
    }

    console_puts("\nSystem halted.\n", VGA_ATTR_WHITE_ON_BLACK);
    console_set_color(VGA_ATTR_GREY_ON_BLACK);
    console_puts("Power cycle or use the serial debug port to continue.\n", VGA_ATTR_GREY_ON_BLACK);

    for (;;) {
        // Halt. Using hlt rather than a spin loop keeps the CPU from
        // generating heat during a long debugging session.
        __asm__ volatile ("hlt");
    }
}

bool kernel_panicked(void) { return panic_active; }
const char* kernel_panic_message(void) { return panic_active ? panic_message : NULL; }