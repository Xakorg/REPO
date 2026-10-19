/**
 * ============================================================================
 * VOLTRA OS KERNEL - ACCELEROMETER / GYROSCOPE SENSOR HUB
 * ============================================================================
 *
 * VoltraMax carries a 6-axis IMU (3-axis accelerometer + 3-axis gyroscope)
 * on an I2C bus. These sensors drive:
 *   - Auto-rotation of the screen when the user tilts the device
 *   - Shake-to-undo in VoltraStudio
 *   - Fold detection as a backup to the hinge encoder
 *   - Step counting and motion-based screen locking
 *   - Game controller tilt input in Game Hub
 *
 * The kernel runs a simple complementary filter to fuse accel + gyro into a
 * stable orientation quaternion, which the compositor uses for parallax
 * wallpaper and the auto-rotate state machine.
 * ============================================================================
 */

#ifndef VOLTRA_ACCELEROMETER_H
#define VOLTRA_ACCELEROMETER_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_IMU_I2C_ADDR        0x68    // BMI270
#define VOLTRA_IMU_POLL_MS         10      // 100Hz
#define VOLTRA_IMU_SAMPLE_COUNT    16

// Gravity in milli-g
#define VOLTRA_GRAVITY_MG          1000

// Auto-rotate orientations
typedef enum {
    VOLTRA_ORIENTATION_PORTRAIT = 0,
    VOLTRA_ORIENTATION_LANDSCAPE,
    VOLTRA_ORIENTATION_PORTRAIT_FLIPPED,
    VOLTRA_ORIENTATION_LANDSCAPE_FLIPPED,
    VOLTRA_ORIENTATION_FACE_UP,
    VOLTRA_ORIENTATION_FACE_DOWN,
    VOLTRA_ORIENTATION_MAX
} voltra_orientation_t;

// A raw sensor sample
typedef struct {
    int16_t accel_x, accel_y, accel_z;    // milli-g
    int16_t gyro_x, gyro_y, gyro_z;       // milli-degrees/second
    int16_t mag_x, mag_y, mag_z;          // milli-gauss
    int16_t temperature;                  // milli-degrees C
    uint32_t timestamp_ms;
} voltra_imu_sample_t;

// Fused orientation from the complementary filter
typedef struct {
    float roll;                           // degrees
    float pitch;
    float yaw;                            // unreliable without mag fusion
    float w, x, y, z;                     // quaternion
    bool valid;
} voltra_orientation_data_t;

// The IMU driver state
typedef struct {
    bool initialized;
    bool detected;
    bool powered;
    uint8_t i2c_address;

    // Accelerometer configuration
    uint16_t accel_range_g;               // 2, 4, 8, 16
    uint16_t accel_bandwidth_hz;
    uint16_t accel_oversampling;

    // Gyroscope configuration
    uint16_t gyro_range_dps;              // 125, 250, 500, 1000, 2000
    uint16_t gyro_bandwidth_hz;
    uint16_t gyro_oversampling;

    // Feature toggles
    bool step_counter_enabled;
    bool freefall_enabled;
    bool high_g_interrupt;
    bool low_g_interrupt;
    bool orientation_detector_enabled;
    bool tap_detector_enabled;

    // Complementary filter
    float complementary_alpha;            // 0.98 normally
    voltra_orientation_data_t orientation;
    voltra_orientation_t screen_orientation;

    // Step counting
    uint32_t step_count;
    bool step_detected;
    uint8_t step_activity;                // 0=idle 1=walking 2=running

    // Shake detection
    uint32_t shake_count;
    bool shake_detected;
    uint32_t last_shake_ms;

    // Auto-rotate
    bool auto_rotate_enabled;
    uint32_t last_orientation_change_ms;
    bool rotation_locked;

    // Filter state: a ring buffer of the most recent samples plus how many
    // of them are actually populated (it fills before it wraps)
    voltra_imu_sample_t samples[VOLTRA_IMU_SAMPLE_COUNT];
    uint8_t sample_index;                // next slot to write
    uint8_t samples_filled;              // 0..VOLTRA_IMU_SAMPLE_COUNT

    // Statistics
    uint64_t sample_count;               // lifetime total
    uint32_t error_count;
    uint32_t i2c_errors;
} voltra_imu_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int accelerometer_init(void);
int accelerometer_probe(void);
int accelerometer_power_on(void);
int accelerometer_power_off(void);
bool accelerometer_detected(void);
void accelerometer_shutdown(void);

// Sampling
int accelerometer_read_sample(voltra_imu_sample_t* out);
int accelerometer_poll(void);
int accelerometer_get_accel(int16_t* x, int16_t* y, int16_t* z);
int accelerometer_get_gyro(int16_t* x, int16_t* y, int16_t* z);
int accelerometer_get_mag(int16_t* x, int16_t* y, int16_t* z);
int16_t accelerometer_get_temperature(void);

// Configuration
int accelerometer_set_accel_range(uint16_t range_g);
int accelerometer_set_gyro_range(uint16_t range_dps);
int accelerometer_set_bandwidth(uint16_t odr_hz);
int accelerometer_set_oversampling(uint16_t osr);

// Orientation
int accelerometer_enable_orientation(bool enabled);
int accelerometer_get_orientation(voltra_orientation_data_t* out);
int accelerometer_get_orientation_degrees(float* roll, float* pitch, float* yaw);
voltra_orientation_t accelerometer_screen_orientation(void);
const char* accelerometer_orientation_name(voltra_orientation_t o);
float accelerometer_tilt_angle(void);
int accelerometer_is_flat(void);
int accelerometer_is_upright(void);

// Auto-rotate
int accelerometer_enable_auto_rotate(bool enabled);
bool accelerometer_auto_rotate_enabled(void);
int accelerometer_lock_rotation(bool locked);
int accelerometer_set_default_orientation(voltra_orientation_t o);

// Features
int accelerometer_enable_step_counter(bool enabled);
uint32_t accelerometer_step_count(void);
int accelerometer_reset_steps(void);
int accelerometer_get_activity(uint8_t* activity);

int accelerometer_enable_shake_detection(bool enabled);
bool accelerometer_shake_detected(void);
uint32_t accelerometer_shake_count(void);
int accelerometer_clear_shake(void);

int accelerometer_enable_freefall(bool enabled);
bool accelerometer_in_freefall(void);

int accelerometer_enable_high_g(bool enabled, uint16_t threshold_g);
int accelerometer_enable_low_G(bool enabled, uint16_t threshold_g);
int accelerometer_enable_tap(bool enabled, uint8_t axis);

// Calibration
int accelerometer_calibrate_offset(int16_t x, int16_t y, int16_t z);
int accelerometer_run_gyro_calibration(uint32_t samples);
int accelerometer_reset_calibration(void);

// Diagnostics
int accelerometer_self_test(void);
uint32_t accelerometer_sample_count(void);
uint32_t accelerometer_error_count(void);
void accelerometer_dump_state(void);

#endif // VOLTRA_ACCELEROMETER_H
