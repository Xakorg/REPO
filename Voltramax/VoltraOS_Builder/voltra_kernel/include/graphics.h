#ifndef GRAPHICS_H
#define GRAPHICS_H

#include <stdint.h>
#include "multiboot.h"
#include "vga.h"

// ----------------------------------------------------------------------------
// LINEAR FRAMEBUFFER GRAPHICS ENGINE
// The kernel renders everything (boot animation, compositor frames, lock screen
// hints) into a 32-bit linear framebuffer handed to us by GRUB's VESA support.
// ----------------------------------------------------------------------------

// Standard ARGB colors used across the boot animation and compositor
#define COLOR_BLACK       0xFF000000
#define COLOR_WHITE       0xFFFFFFFF
#define COLOR_RED         0xFFFF0000
#define COLOR_GREEN       0xFF00FF00
#define COLOR_BLUE        0xFF0000FF
#define COLOR_VOLTRA_BLUE 0xFF1E90FF
#define COLOR_DARK_GREY   0xFF333333
#define COLOR_YELLOW      0xFFFFFF00
#define COLOR_CYAN        0xFF00FFFF
#define COLOR_MAGENTA     0xFFFF00FF
#define COLOR_ORANGE      0xFFFF8000
#define COLOR_PURPLE      0xFFA855F7

// Initialize the graphics engine from the GRUB multiboot info structure
void graphics_init(multiboot_info_t* mbd);

// Core pixel primitive
void put_pixel(uint32_t x, uint32_t y, uint32_t color);

// High-level drawing
void draw_rect(uint32_t x, uint32_t y, uint32_t width, uint32_t height, uint32_t color);
void clear_screen(uint32_t color);
void draw_gradient(uint32_t color_top, uint32_t color_bottom);
void draw_xakteir_background(uint32_t offset);
void draw_circle(uint32_t cx, uint32_t cy, uint32_t radius, uint32_t color);
void draw_line(uint32_t x0, uint32_t y0, uint32_t x1, uint32_t y1, uint32_t color);
void draw_rounded_rect(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t radius, uint32_t color);
void draw_alpha_rect(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t color, uint8_t alpha);
void draw_progress_bar(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t percent, uint32_t fg, uint32_t bg);
void draw_spinner(uint32_t cx, uint32_t cy, uint32_t radius, uint32_t frame, uint32_t color);
void draw_wifi_bars(uint32_t x, uint32_t y, uint32_t strength, uint32_t color);
void draw_battery_icon(uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint32_t percent, uint32_t color);
void draw_weather_icon(uint32_t x, uint32_t y, uint32_t scale, uint32_t weather_type);

// Screen dimensions
uint32_t get_screen_width(void);
uint32_t get_screen_height(void);
uint32_t get_framebuffer_pitch(void);
void* get_framebuffer(void);

// Text rendering (implemented in font.c, declared here for convenience)
void draw_char(char c, uint32_t x, uint32_t y, uint32_t fg_color, uint32_t bg_color);
void draw_string(const char* str, uint32_t x, uint32_t y, uint32_t fg_color, uint32_t bg_color);
void draw_char_scaled(char c, uint32_t x, uint32_t y, uint32_t fg_color, uint32_t bg_color, uint32_t scale);
void draw_string_scaled(const char* str, uint32_t x, uint32_t y, uint32_t fg_color, uint32_t bg_color, uint32_t scale);
void draw_string_centered(const char* str, uint32_t y, uint32_t fg, uint32_t bg, uint32_t scale);

#endif // GRAPHICS_H
