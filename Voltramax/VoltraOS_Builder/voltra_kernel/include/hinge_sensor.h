/**
 * ============================================================================
 * VOLTRA OS KERNEL - HINGE ANGLE SENSOR (foldable 5-in-1 support)
 * ============================================================================
 *
 * The VoltraMax has a dual-hinge foldable display. Each hinge reports a
 * rotation angle between its two halves via a Hall-effect + magnet encoder
 * behind a 12-bit SPI ADC. The kernel samples both hinges every 5ms and the
 * device manager uses the values to decide which of the 5 hardware modes
 * the device is in.
 *
 * ANGLE TO MODE MAPPING:
 *    0 deg  (fully flat)        -> TABLET       (single flat canvas)
 *   90 deg  (laptop)            -> NORMAL       (clamshell, keyboard visible)
 *  180 deg  (flat-open)         -> STYLUS       (wide canvas, pen-first)
 *  270 deg  (tent/stand)         -> TV           (tall, media-first)
 *  360 deg  (folded closed)     -> TABLET       (book/tablet, cover display)
 *   +/-     (mid-range + dual)  -> DUAL_TABLET  (two users, split screen)
 *
 * The kernel debounces angle changes and requires the angle to be STABLE for
 * 250ms before switching modes, so the user can pass through intermediate
 * angles (like 45 deg on the way from 0 to 90) without triggering a mode
 * change they did not want.
 * ============================================================================
 */

#ifndef VOLTRA_HINGE_SENSOR_H
#define VOLTRA_HINGE_SENSOR_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_HINGE_COUNT      2
#define VOLTRA_HINGE_SAMPLES    8       // circular buffer depth per hinge
#define VOLTRA_HINGE_DEBOUNCE_MS 250
#define VOLTRA_HINGE_SAMPLE_MS   5

// SPI device addresses for the two hinge ADCs
#define VOLTRA_HINGE_LEFT_SPI   0x02
#define VOLTRA_HINGE_RIGHT_SPI  0x03

// Calibration: raw ADC value -> degrees
#define VOLTRA_HINGE_RAW_MIN    0
#define VOLTRA_HINGE_RAW_MAX    4095    // 12-bit ADC
#define VOLTRA_HINGE_DEG_MIN    (-180)
#define VOLTRA_HINGE_DEG_MAX    180

// One hinge's state
typedef struct {
    uint8_t index;                         // 0=left, 1=right
    uint8_t spi_address;
    bool present;
    bool calibrated;

    // Raw and filtered angle
    int raw_angle;                         // straight from the ADC
    int filtered_angle;                    // after the moving-average filter
    int reported_angle;                    // after debounce, what the system sees

    // Circular sample buffer for the moving average
    int samples[VOLTRA_HINGE_SAMPLES];
    uint8_t sample_index;
    uint8_t sample_count;

    // Calibration curve
    int raw_zero;                          // raw value that maps to 0 degrees
    int raw_per_degree;                    // raw counts per degree

    // Hinge limits (mechanical stops)
    int min_angle;
    int max_angle;

    // State
    bool moving;
    bool at_limit;
    uint32_t last_change_ms;
    uint32_t stable_since_ms;
    bool has_pending_angle;
} voltra_hinge_t;

// Combined dual-hinge state
typedef struct {
    bool initialized;
    voltra_hinge_t hinges[VOLTRA_HINGE_COUNT];

    // Derived system state
    int effective_angle;                   // average of both hinges
    bool is_flat;                          // both hinges at 0 (fully open flat)
    bool is_folded;                        // both hinges at 180 (closed)
    bool is_balanced;                      // hinges symmetric (laptop/tablet)
    bool is_asymmetric;                    // hinges differ (tent mode)

    // Movement tracking for gesture detection
    int angular_velocity;                  // degrees per second
    bool is_opening;
    bool is_closing;

    uint32_t sample_count;
    uint32_t error_count;
} voltra_hinges_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int hinge_sensor_init(void);
int hinge_sensor_read_raw(uint8_t hinge_index);
int hinge_sensor_sample(void);            // read both hinges, filter, debounce
int hinge_sensor_get_angle(uint8_t hinge_index);
int hinge_sensor_get_effective_angle(void);
bool hinge_sensor_is_flat(void);
bool hinge_sensor_is_folded(void);
bool hinge_sensor_is_moving(void);
int hinge_sensor_angular_velocity(void);

// Calibration
int hinge_sensor_calibrate(uint8_t hinge_index, int raw_zero);
int hinge_sensor_calibrate_range(uint8_t hinge_index, int raw_at_min, int raw_at_max);
int hinge_sensor_set_limits(uint8_t hinge_index, int min_angle, int max_angle);
int hinge_sensor_reset_calibration(uint8_t hinge_index);

// Filtering
int hinge_sensor_reset_filter(void);
int hinge_sensor_set_sample_count(uint8_t count);

// Gesture detection
bool hinge_sensor_detect_fold_toward(void);
bool hinge_sensor_detect_fold_away(void);
bool hinge_sensor_detect_tent_mode(void);
bool hinge_sensor_detect_balanced(void);

int hinge_sensor_self_test(void);
void hinge_sensor_dump(void);
void hinge_sensor_shutdown(void);

#endif // VOLTRA_HINGE_SENSOR_H
