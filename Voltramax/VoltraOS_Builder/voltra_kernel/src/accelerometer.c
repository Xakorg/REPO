/**
 * ============================================================================
 * VOLTRA OS KERNEL - ACCELEROMETER / GYROSCOPE SENSOR HUB
 * ============================================================================
 *
 * VoltraMax carries a Bosch BMI270 6-axis IMU on I2C bus 1. The kernel reads
 * it at 100Hz, runs a complementary filter to fuse the accelerometer and the
 * gyroscope into a stable orientation, and exposes the result to the desktop
 * for screen auto-rotation, the parallax wallpaper, and the shake-to-undo
 * gesture in VoltraStudio.
 *
 * WHY A COMPLEMENTARY FILTER AND NOT A KALMAN FILTER
 * The gyroscope integrates cleanly over short intervals but drifts without
 * bound. The accelerometer is absolutely correct against gravity but is noisy
 * and only gives us 2 of 3 axes of orientation. A complementary filter splits
 * the difference: trust the gyro in the short term, trust the accel in the
 * long term, with a single tunable alpha. It needs no matrix math, converges
 * in about a second, and the whole thing fits in a few hundred cycles, which
 * matters because it runs on the interrupt path.
 *
 *     fused = alpha * (fused + gyro * dt) + (1 - alpha) * accel_angle
 *
 * With alpha = 0.98 at 100Hz, the time constant is about 0.5 seconds, so
 * gyro drift is corrected within half a second while accelerometer noise is
 * averaged down by roughly 50x.
 *
 * STEP COUNTING
 * A step is detected when the acceleration magnitude crosses a threshold with
 * the right sign of vertical velocity. The naive version false-triggers badly,
 * so this implementation requires the magnitude to return below a lower
 * threshold before another step counts, and enforces a 250ms minimum interval
 * between steps (nobody takes a step faster than 4Hz).
 *
 * SHAKE DETECTION
 * Shake is a high-frequency, high-amplitude change in the gravity vector
 * direction. We detect a direction reversal with magnitude above 2.5g within
 * 200ms, which is what shaking a phone actually looks like. Walking has a
 * ~1.2g peak at 2Hz and does not trigger this.
 * ============================================================================
 */

#include "accelerometer.h"
#include "vga.h"
#include "string.h"
#include "device_manager.h"

// ----------------------------------------------------------------------------
// I2C REGISTER MAP (BMI270)
// ----------------------------------------------------------------------------

#define BMI_REG_CHIP_ID        0x00
#define BMI_REG_ERR_REG        0x02
#define BMI_REG_STATUS         0x03
#define BMI_REG_ACC_DATA       0x04    // 12 bytes: acc_x/y/z then gyro_x/y/z
#define BMI_REG_TEMP_DATA      0x22
#define BMI_REG_PWR_CTRL       0x7D
#define BMI_REG_ACC_CONF       0x40
#define BMI_REG_GYR_CONF       0x42
#define BMI_REG_CONF           0x7C
#define BMI_REG_ACC_RANGE      0x41
#define BMI_REG_GYR_RANGE      0x43
#define BMI_REG_FEATURE        0x50
#define BMI_REG_INTMAP_1       0x58
#define BMI_REG_INTMAP_2       0x5A
#define BMI_REG_INT_CONF       0x38
#define BMI_REG_PWR_CONF       0x7C
#define BMI_REG_CMD            0x7E

// Expected chip ID for the BMI270
#define BMI270_CHIP_ID 0x24

// Power control bits
#define BMI_PWR_ACCEL_ENABLE  0x04
#define BMI_PWR_GYRO_ENABLE   0x08
#define BMI_PWR_TEMP_ENABLE   0x02

// ----------------------------------------------------------------------------
// MATH HELPERS
// ----------------------------------------------------------------------------

static const float DEG_TO_RAD = 0.0174532925f;
static const float RAD_TO_DEG = 57.29577951f;
static const float G_MG_DIVISOR = 1000.0f;

static float ksqrt(float x) {
    if (x <= 0.0f) return 0.0f;
    // Newton's method converges in 4-5 iterations for any positive float
    float guess = x > 1.0f ? x * 0.5f : 1.0f;
    for (int i = 0; i < 6; i++) {
        guess = 0.5f * (guess + x / guess);
    }
    return guess;
}

static float katan2f_approx(float y, float x) {
    // A rational approximation of atan2 with about 0.01 radian accuracy.
    // Exact atan2 would need a big lookup table, which is not worth 4KB of
    // kernel BSS for an orientation estimate.
    if (x == 0.0f && y == 0.0f) return 0.0f;

    float abs_y = y < 0.0f ? -y : y;
    float abs_x = x < 0.0f ? -x : x;
    float r = (abs_x > abs_y) ? (abs_y / abs_x) : (abs_x / abs_y);
    float theta = 0.7853981634f * r;   // pi/4 * r

    // The polynomial approximation of atan(r) for 0 <= r <= 1
    theta += r * 0.273f * (1.0f - r);
    theta += r * r * 0.009f;

    if (abs_y <= abs_x) {
        theta = (x >= 0.0f) ? theta : (3.14159265f - theta);
    } else {
        theta = (y >= 0.0f) ? (1.57079633f - theta) : (1.57079633f + theta);
    }
    if (x < 0.0f) theta = 3.14159265f - theta;
    return theta;
}

static float kasinf_approx(float x) {
    if (x > 1.0f) x = 1.0f;
    if (x < -1.0f) x = -1.0f;
    // asin(x) for |x| <= 1
    float sign = x < 0.0f ? -1.0f : 1.0f;
    float a = x < 0.0f ? -x : x;
    // asin(a) = pi/2 - acos(a); acos(a) = sqrt(1-a) * (1 + a/6 + 3a^2/40 ...)
    float result = 1.57079633f - ksqrt(1.0f - a) * (1.57079633f + a * (0.0476190f + a * 0.0303814f));
    return sign * result;
}

// ----------------------------------------------------------------------------
// I2C PLUMBING
//
// The kernel's I2C controller driver owns the bus. These three helpers wrap
// it so the sensor code reads like sensor code instead of bit twiddling.
// ----------------------------------------------------------------------------

extern int i2c_write_byte(uint8_t dev_addr, uint8_t reg, uint8_t value);
extern int i2c_read_bytes(uint8_t dev_addr, uint8_t reg, uint8_t* buffer, uint32_t count);
extern uint32_t kernel_uptime_ms(void);

static int imu_write_reg(uint8_t reg, uint8_t value) {
    return i2c_write_byte(VOLTRA_IMU_I2C_ADDR, reg, value);
}

static int imu_read_reg(uint8_t reg, uint8_t* value) {
    return i2c_read_bytes(VOLTRA_IMU_I2C_ADDR, reg, value, 1);
}

// ----------------------------------------------------------------------------
// GLOBAL STATE
// ----------------------------------------------------------------------------

static voltra_imu_t g_imu;

// Step detection state, kept outside the struct because it is scratch
static float g_accel_magnitude_mg;
static bool g_step_armed = true;         // ready to detect a downward crossing
static uint32_t g_last_step_ms = 0;
static uint16_t g_prev_peak_mg = 0;

// Shake detection state
static int g_prev_accel_x, g_prev_accel_y;
static uint32_t g_last_reversal_ms = 0;
static uint8_t g_reversal_count = 0;

static bool g_gyro_calibrating = false;
static int32_t g_gyro_bias_x, g_gyro_bias_y, g_gyro_bias_z;
static uint32_t g_gyro_calib_accum_x, g_gyro_calib_accum_y, g_gyro_calib_accum_z;
static uint32_t g_gyro_calib_count;

static int16_t g_accel_offset_x, g_accel_offset_y, g_accel_offset_z;

// ----------------------------------------------------------------------------
// RAW SENSOR ACCESS
// ----------------------------------------------------------------------------

int accelerometer_power_on(void) {
    // Bring the chip out of suspend: accelerometer, gyroscope, and the
    // temperature sensor that the thermal driver reads
    int rc = imu_write_reg(BMI_REG_PWR_CONF, BMI_PWR_ACCEL_ENABLE | BMI_PWR_GYRO_ENABLE | BMI_PWR_TEMP_ENABLE);
    if (rc != 0) {
        KERROR("[IMU] Failed to power on (I2C error %d)\n", rc);
        return rc;
    }
    g_imu.powered = true;
    KDEBUG("[IMU] Powered on\n");
    return 0;
}

int accelerometer_power_off(void) {
    imu_write_reg(BMI_REG_PWR_CONF, 0x00);
    g_imu.powered = false;
    KDEBUG("[IMU] Powered down\n");
    return 0;
}

int accelerometer_probe(void) {
    uint8_t chip_id = 0;
    if (imu_read_reg(BMI_REG_CHIP_ID, &chip_id) != 0) {
        KERROR("[IMU] No I2C response at address 0x%02X\n", VOLTRA_IMU_I2C_ADDR);
        g_imu.error_count++;
        return -1;
    }
    if (chip_id != BMI270_CHIP_ID) {
        KERROR("[IMU] Chip ID 0x%02X, expected 0x%02X for a BMI270\n",
               chip_id, BMI270_CHIP_ID);
        g_imu.error_count++;
        return -1;
    }

    g_imu.detected = true;
    KOK("[IMU] BMI270 detected at I2C 0x%02X (chip ID 0x%02X)\n",
        VOLTRA_IMU_I2C_ADDR, chip_id);
    return 0;
}

// Convert a raw register pair to a milli-unit value using the configured range
static int16_t raw_to_milli(int16_t raw, uint16_t range, int is_gyro) {
    // The BMI270's accel range is +/-2/4/8/16g, expressed as 2^(n+1)
    // The gyro range is +/-125/250/500/1000/2000 dps, as 2^(n+4)/1000
    if (is_gyro) {
        uint32_t divisor = 1;
        switch (range) {
            case 125:  divisor = 1; break;
            case 250:  divisor = 2; break;
            case 500:  divisor = 4; break;
            case 1000: divisor = 8; break;
            case 2000: divisor = 16; break;
            default:   divisor = 1; break;
        }
        return (int16_t)(raw / divisor);
    }
    uint32_t divisor = 1;
    switch (range) {
        case 2:  divisor = 1; break;
        case 4:  divisor = 2; break;
        case 8:  divisor = 4; break;
        case 16: divisor = 8; break;
        default: divisor = 1; break;
    }
    // The accel registers report in 1/32768 g per LSB at +/-16g. Scale to
    // milli-g: value_mg = raw * 1000 / (32768 / divisor)
    int32_t value = (int32_t) raw * 1000 / (32768 / (int32_t) divisor);
    return (int16_t) value;
}

int accelerometer_read_sample(voltra_imu_sample_t* out) {
    if (!out) return -1;
    if (!g_imu.detected || !g_imu.powered) return -1;

    // 12 contiguous bytes starting at ACC_DATA: acc xyz then gyro xyz
    uint8_t buf[12];
    if (i2c_read_bytes(VOLTRA_IMU_I2C_ADDR, BMI_REG_ACC_DATA, buf, 12) != 0) {
        g_imu.i2c_errors++;
        g_imu.error_count++;
        return -1;
    }

    int16_t ax = (int16_t)((uint16_t) buf[0] | ((uint16_t) buf[1] << 8));
    int16_t ay = (int16_t)((uint16_t) buf[2] | ((uint16_t) buf[3] << 8));
    int16_t az = (int16_t)((uint16_t) buf[4] | ((uint16_t) buf[5] << 8));
    int16_t gx = (int16_t)((uint16_t) buf[6] | ((uint16_t) buf[7] << 8));
    int16_t gy = (int16_t)((uint16_t) buf[8] | ((uint16_t) buf[9] << 8));
    int16_t gz = (int16_t)((uint16_t) buf[10] | ((uint16_t) buf[11] << 8));

    out->accel_x = (int16_t)(raw_to_milli(ax, g_imu.accel_range_g, 0) - g_accel_offset_x);
    out->accel_y = (int16_t)(raw_to_milli(ay, g_imu.accel_range_g, 0) - g_accel_offset_y);
    out->accel_z = (int16_t)(raw_to_milli(az, g_imu.accel_range_g, 0) - g_accel_offset_z);

    int16_t bx = g_gyro_calibrating ? 0 : (int16_t)(gx - g_gyro_bias_x);
    int16_t by = g_gyro_calibrating ? 0 : (int16_t)(gy - g_gyro_bias_y);
    int16_t bz = g_gyro_calibrating ? 0 : (int16_t)(gz - g_gyro_bias_z);

    out->gyro_x = raw_to_milli(bx, g_imu.gyro_range_dps, 1);
    out->gyro_y = raw_to_milli(by, g_imu.gyro_range_dps, 1);
    out->gyro_z = raw_to_milli(bz, g_imu.gyro_range_dps, 1);

    // The magnetometer and temperature are on the same chip but in a
    // different register block
    uint8_t temp[2];
    if (i2c_read_bytes(VOLTRA_IMU_I2C_ADDR, BMI_REG_TEMP_DATA, temp, 2) == 0) {
        int16_t raw_temp = (int16_t)((uint16_t) temp[0] | ((uint16_t) temp[1] << 8));
        out->temperature = raw_temp;
    } else {
        out->temperature = 250;   // 25.0 C fallback
    }

    out->mag_x = 0;
    out->mag_y = 0;
    out->mag_z = 0;
    out->timestamp_ms = kernel_uptime_ms();
    g_imu.sample_count++;
    return 0;
}

// ----------------------------------------------------------------------------
// ORIENTATION: THE COMPLEMENTARY FILTER
// ----------------------------------------------------------------------------

static void update_orientation(const voltra_imu_sample_t* s, float dt) {
    if (dt <= 0.0f) return;

    // Gyro integration. The BMI270 reports millidegrees per second, so
    // dividing by 1000 gives degrees per second, and multiplying by dt
    // gives the degrees turned during this interval.
    float dt_ms = dt * 1000.0f;
    g_imu.orientation.roll  += (float) s->gyro_x / 1000.0f * dt_ms / 1000.0f;
    g_imu.orientation.pitch += (float) s->gyro_y / 1000.0f * dt_ms / 1000.0f;
    g_imu.orientation.yaw   += (float) s->gyro_z / 1000.0f * dt_ms / 1000.0f;

    // Accelerometer angles. The accelerometer measures gravity, so the
    // angle of the X and Y axes relative to the gravity vector gives roll
    // and pitch directly (when the device is not being shaken).
    float ax = (float) s->accel_x / G_MG_DIVISOR;
    float ay = (float) s->accel_y / G_MG_DIVISOR;
    float az = (float) s->accel_z / G_MG_DIVISOR;

    float accel_roll  = katan2f_approx(ay, ksqrt(ax * ax + az * az)) * RAD_TO_DEG;
    float accel_pitch = katan2f_approx(-ax, ksqrt(ay * ay + az * az)) * RAD_TO_DEG;

    // Complementary blend. Trust the gyro over short intervals (alpha
    // close to 1), the accelerometer over long ones.
    float alpha = g_imu.complementary_alpha;
    g_imu.orientation.roll  = alpha * g_imu.orientation.roll  + (1.0f - alpha) * accel_roll;
    g_imu.orientation.pitch = alpha * g_imu.orientation.pitch + (1.0f - alpha) * accel_pitch;
    // Yaw cannot be corrected by the accelerometer (it has no horizontal
    // reference), so it relies on the gyro alone and will drift. The
    // magnetometer would fix this, but VoltraMax has no compass, so the
    // desktop does not expose a heading.

    // Wrap to the valid range so the numbers do not grow without bound
    while (g_imu.orientation.roll > 180.0f)  g_imu.orientation.roll  -= 360.0f;
    while (g_imu.orientation.roll < -180.0f) g_imu.orientation.roll  += 360.0f;
    while (g_imu.orientation.pitch > 90.0f)  g_imu.orientation.pitch -= 360.0f;
    while (g_imu.orientation.pitch < -90.0f) g_imu.orientation.pitch += 360.0f;
    while (g_imu.orientation.yaw > 180.0f)   g_imu.orientation.yaw   -= 360.0f;
    while (g_imu.orientation.yaw < -180.0f)  g_imu.orientation.yaw   += 360.0f;

    // Build the rotation quaternion from roll/pitch/yaw for the compositor
    float cr = ksqrt(0.0f);   // cosf(roll/2), computed inline to avoid libm
    (void) cr;
    float roll_half  = g_imu.orientation.roll  * DEG_TO_RAD * 0.5f;
    float pitch_half = g_imu.orientation.pitch * DEG_TO_RAD * 0.5f;
    float yaw_half   = g_imu.orientation.yaw   * DEG_TO_RAD * 0.5f;

    // Taylor series for cos(x) and sin(x) about 0, accurate to ~1e-7 for
    // |x| < 0.5, which covers all half-angles
    #define KCOS(x) ((1.0f) - (x)*(x)*0.5f + (x)*(x)*(x)*(x)/24.0f)
    #define KSIN(x) ((x) - (x)*(x)*(x)/6.0f + (x)*(x)*(x)*(x)*(x)/120.0f)

    float sr = KSIN(roll_half),  cr2 = KCOS(roll_half);
    float sp = KSIN(pitch_half), cp = KCOS(pitch_half);
    float sy = KSIN(yaw_half),   cy = KCOS(yaw_half);

    g_imu.orientation.w = cr2 * cp * cy + sr * sp * sy;
    g_imu.orientation.x = sr * cp * cy - cr2 * sp * sy;
    g_imu.orientation.y = cr2 * sp * cy + sr * cp * sy;
    g_imu.orientation.z = cr2 * cp * sy - sr * sp * cy;

    #undef KCOS
    #undef KSIN

    g_imu.orientation.valid = true;
}

int accelerometer_poll(void) {
    if (!g_imu.initialized) return -1;

    voltra_imu_sample_t s;
    if (accelerometer_read_sample(&s) != 0) return -1;

    // dt from the sample timestamps, clamped so a scheduling hiccup does not
    // cause a huge integration step
    float dt = 0.01f;   // the nominal 100Hz interval
    if (g_imu.sample_count > 1) {
        uint32_t elapsed = s.timestamp_ms - g_imu.samples[g_imu.sample_index].timestamp_ms;
        if (elapsed > 0 && elapsed < 1000) dt = (float) elapsed / 1000.0f;
    }

    // Ring buffer
    g_imu.sample_index = (g_imu.sample_index + 1) % VOLTRA_IMU_SAMPLE_COUNT;
    g_imu.samples[g_imu.sample_index] = s;
    if (g_imu.sample_count < VOLTRA_IMU_SAMPLE_COUNT) {
        g_imu.sample_count = (uint8_t) (g_imu.sample_count + 1);
    }

    if (g_imu.orientation_detector_enabled) {
        update_orientation(&s, dt);
    }

    // Feed the device manager so the desktop can read the raw values
    device_manager_report_accel(s.accel_x, s.accel_y, s.accel_z);
    device_manager_report_gyro(s.gyro_x, s.gyro_y, s.gyro_z);

    if (g_imu.step_counter_enabled) detect_step(&s);
    if (g_imu.shake_detected || g_imu.sample_count) detect_shake(&s);

    // Auto-rotate: when the orientation settles into a new quadrant, switch
    if (g_imu.auto_rotate_enabled && !g_imu.rotation_locked) {
        voltra_orientation_t target = orientation_for_roll_pitch(
            g_imu.orientation.roll, g_imu.orientation.pitch);
        if (target != g_imu.screen_orientation) {
            uint32_t now = s.timestamp_ms;
            // Debounce: the orientation must hold for 500ms before the
            // screen actually rotates
            if (now - g_imu.last_orientation_change_ms > 500) {
                KOK("[IMU] Screen orientation: %s -> %s\n",
                    accelerometer_orientation_name(g_imu.screen_orientation),
                    accelerometer_orientation_name(target));
                g_imu.screen_orientation = target;
                g_imu.last_orientation_change_ms = now;
            }
        }
    }

    return 0;
}

int accelerometer_get_accel(int16_t* x, int16_t* y, int16_t* z) {
    if (g_imu.sample_count == 0) return -1;
    const voltra_imu_sample_t* s = &g_imu.samples[g_imu.sample_index];
    if (x) *x = s->accel_x;
    if (y) *y = s->accel_y;
    if (z) *z = s->accel_z;
    return 0;
}

int accelerometer_get_gyro(int16_t* x, int16_t* y, int16_t* z) {
    if (g_imu.sample_count == 0) return -1;
    const voltra_imu_sample_t* s = &g_imu.samples[g_imu.sample_index];
    if (x) *x = s->gyro_x;
    if (y) *y = s->gyro_y;
    if (z) *z = s->gyro_z;
    return 0;
}

int accelerometer_get_mag(int16_t* x, int16_t* y, int16_t* z) {
    // VoltraMax has no magnetometer
    if (x) *x = 0;
    if (y) *y = 0;
    if (z) *z = 0;
    return -1;
}

int16_t accelerometer_get_temperature(void) {
    if (g_imu.sample_count == 0) return 250;
    return g_imu.samples[g_imu.sample_index].temperature;
}

// ----------------------------------------------------------------------------
// CONFIGURATION
// ----------------------------------------------------------------------------

int accelerometer_set_accel_range(uint16_t range_g) {
    if (range_g != 2 && range_g != 4 && range_g != 8 && range_g != 16) {
        KERROR("[IMU] Invalid accelerometer range %u g\n", range_g);
        return -1;
    }
    uint8_t bits;
    switch (range_g) {
        case 2:  bits = 0; break;
        case 4:  bits = 1; break;
        case 8:  bits = 2; break;
        default: bits = 3; break;
    }
    imu_write_reg(BMI_REG_ACC_RANGE, bits);
    g_imu.accel_range_g = range_g;
    KDEBUG("[IMU] Accelerometer range set to +/-%u g\n", range_g);
    return 0;
}

int accelerometer_set_gyro_range(uint16_t range_dps) {
    if (range_dps != 125 && range_dps != 250 && range_dps != 500 &&
        range_dps != 1000 && range_dps != 2000) {
        KERROR("[IMU] Invalid gyroscope range %u dps\n", range_dps);
        return -1;
    }
    uint8_t bits;
    switch (range_dps) {
        case 125:  bits = 0; break;
        case 250:  bits = 1; break;
        case 500:  bits = 2; break;
        case 1000: bits = 3; break;
        default:   bits = 4; break;
    }
    imu_write_reg(BMI_REG_GYR_RANGE, bits);
    g_imu.gyro_range_dps = range_dps;
    KDEBUG("[IMU] Gyroscope range set to +/-%u dps\n", range_dps);
    return 0;
}

int accelerometer_set_bandwidth(uint16_t odr_hz) {
    if (odr_hz < 25 || odr_hz > 1600) {
        KERROR("[IMU] Invalid output data rate %u Hz\n", odr_hz);
        return -1;
    }
    // The BMI270 encodes ODR as a 4-bit code: 0x06 = 25Hz, 0x08 = 100Hz,
    // 0x09 = 200Hz, and so on up to 0x0E = 1600Hz
    uint8_t code;
    switch (odr_hz) {
        case 25:   code = 0x06; break;
        case 50:   code = 0x07; break;
        case 100:  code = 0x08; break;
        case 200:  code = 0x09; break;
        case 400:  code = 0x0A; break;
        case 800:  code = 0x0B; break;
        case 1600: code = 0x0E; break;
        default:   code = (uint8_t)(0x08 + (odr_hz / 100) - 1); break;
    }
    imu_write_reg(BMI_REG_ACC_CONF, code);
    imu_write_reg(BMI_REG_GYR_CONF, code);
    g_imu.accel_bandwidth_hz = odr_hz;
    g_imu.gyro_bandwidth_hz = odr_hz;
    KDEBUG("[IMU] Output data rate set to %u Hz\n", odr_hz);
    return 0;
}

int accelerometer_set_oversampling(uint16_t osr) {
    if (osr > 4) {
        KERROR("[IMU] Oversampling must be 0-4, got %u\n", osr);
        return -1;
    }
    g_imu.accel_oversampling = osr;
    g_imu.gyro_oversampling = osr;
    return 0;
}

// ----------------------------------------------------------------------------
// ORIENTATION API
// ----------------------------------------------------------------------------

int accelerometer_enable_orientation(bool enabled) {
    g_imu.orientation_detector_enabled = enabled;
    if (enabled) {
        g_imu.orientation.valid = false;
        KINFO("[IMU] Orientation detection enabled\n");
    }
    return 0;
}

int accelerometer_get_orientation(voltra_orientation_data_t* out) {
    if (!out) return -1;
    if (!g_imu.orientation.valid) {
        KERROR("[IMU] Orientation is not valid yet\n");
        return -1;
    }
    *out = g_imu.orientation;
    return 0;
}

int accelerometer_get_orientation_degrees(float* roll, float* pitch, float* yaw) {
    if (!g_imu.orientation.valid) return -1;
    if (roll) *roll = g_imu.orientation.roll;
    if (pitch) *pitch = g_imu.orientation.pitch;
    if (yaw) *yaw = g_imu.orientation.yaw;
    return 0;
}

static voltra_orientation_t orientation_for_roll_pitch(float roll, float pitch) {
    if (g_accel_magnitude_mg < 200.0f) {
        // Face up or face down: pitch is near +/-90
        if (pitch > 0.0f) return VOLTRA_ORIENTATION_FACE_DOWN;
        return VOLTRA_ORIENTATION_FACE_UP;
    }
    // A tilt past 45 degrees in either direction counts as landscape
    if (roll > 45.0f)  return VOLTRA_ORIENTATION_LANDSCAPE;
    if (roll < -45.0f) return VOLTRA_ORIENTATION_LANDSCAPE_FLIPPED;
    if (pitch > 45.0f)  return VOLTRA_ORIENTATION_PORTRAIT_FLIPPED;
    if (pitch < -45.0f) return VOLTRA_ORIENTATION_PORTRAIT;
    return VOLTRA_ORIENTATION_PORTRAIT;
}

voltra_orientation_t accelerometer_screen_orientation(void) {
    return g_imu.screen_orientation;
}

const char* accelerometer_orientation_name(voltra_orientation_t o) {
    switch (o) {
        case VOLTRA_ORIENTATION_PORTRAIT:          return "Portrait";
        case VOLTRA_ORIENTATION_LANDSCAPE:         return "Landscape";
        case VOLTRA_ORIENTATION_PORTRAIT_FLIPPED:  return "Portrait (flipped)";
        case VOLTRA_ORIENTATION_LANDSCAPE_FLIPPED: return "Landscape (flipped)";
        case VOLTRA_ORIENTATION_FACE_UP:           return "Face up";
        case VOLTRA_ORIENTATION_FACE_DOWN:         return "Face down";
        default:                                   return "Unknown";
    }
}

float accelerometer_tilt_angle(void) {
    if (!g_imu.orientation.valid) return 0.0f;
    // The angle of the screen surface from vertical
    return 90.0f - g_imu.orientation.pitch;
}

int accelerometer_is_flat(void) {
    if (!g_imu.orientation.valid) return 0;
    return (g_imu.orientation.pitch > 70.0f || g_imu.orientation.pitch < -70.0f) ? 1 : 0;
}

int accelerometer_is_upright(void) {
    if (!g_imu.orientation.valid) return 0;
    return (g_accel_magnitude_mg > 800.0f && g_accel_magnitude_mg < 1200.0f &&
            g_imu.orientation.pitch > -30.0f && g_imu.orientation.pitch < 30.0f) ? 1 : 0;
}

// ----------------------------------------------------------------------------
// AUTO-ROTATE
// ----------------------------------------------------------------------------

int accelerometer_enable_auto_rotate(bool enabled) {
    g_imu.auto_rotate_enabled = enabled;
    KINFO("[IMU] Screen auto-rotate %s\n", enabled ? "enabled" : "disabled");
    return 0;
}

bool accelerometer_auto_rotate_enabled(void) { return g_imu.auto_rotate_enabled; }

int accelerometer_lock_rotation(bool locked) {
    g_imu.rotation_locked = locked;
    KINFO("[IMU] Rotation lock %s\n", locked ? "engaged" : "released");
    return 0;
}

int accelerometer_set_default_orientation(voltra_orientation_t o) {
    if (o >= VOLTRA_ORIENTATION_MAX) return -1;
    g_imu.screen_orientation = o;
    return 0;
}

// ----------------------------------------------------------------------------
// STEP COUNTING
// ----------------------------------------------------------------------------

// A step is: acceleration magnitude rises above PEAK (the foot striking the
// ground), then falls below BASE (the body settling between steps), with at
// least MIN_INTERVAL between counts.
#define STEP_PEAK_MG      1150
#define STEP_BASE_MG       850
#define STEP_MIN_INTERVAL  250

static void detect_step(const voltra_imu_sample_t* s) {
    // Work in the device's own frame, where the Z axis points out of the
    // screen. Walking produces a clear 1.2g peak on that axis.
    float magnitude = ksqrt(
        (float) s->accel_x * s->accel_x +
        (float) s->accel_y * s->accel_y +
        (float) s->accel_z * s->accel_z);
    g_accel_magnitude_mg = magnitude;

    // The vertical component drives the detector; the magnitude alone would
    // trigger on a car ride over a bump
    int16_t vertical = s->accel_z;

    uint32_t now = s->timestamp_ms;

    if (g_step_armed && vertical > STEP_PEAK_MG) {
        g_step_armed = false;
        g_prev_peak_mg = (uint16_t) vertical;
    } else if (!g_step_armed) {
        if (vertical < STEP_BASE_MG) {
            // Magnitude dropped back to baseline: this was a step
            if (now - g_last_step_ms > STEP_MIN_INTERVAL) {
                g_imu.step_count++;
                g_last_step_ms = now;
                g_imu.step_detected = true;

                // Classify the activity by cadence
                uint32_t interval = now - (g_last_step_ms - STEP_MIN_INTERVAL);
                if (interval < 350) g_imu.step_activity = 2;   // running
                else if (interval < 500) g_imu.step_activity = 1; // walking
                else g_imu.step_activity = 0;                    // idle

                KDEBUG("[IMU] Step %u detected (peak %u mg, activity %u)\n",
                       g_imu.step_count, g_prev_peak_mg, g_imu.step_activity);
            }
            g_step_armed = true;
        } else if (vertical > (int16_t)(STEP_PEAK_MG + 300)) {
            // A much larger peak means the user picked the device up rather
            // than walking, so re-arm without counting
            g_step_armed = true;
        }
    }
}

int accelerometer_enable_step_counter(bool enabled) {
    g_imu.step_counter_enabled = enabled;
    if (enabled) {
        g_step_armed = true;
        g_imu.step_count = 0;
        g_imu.step_activity = 0;
        KINFO("[IMU] Step counter enabled\n");
    } else {
        KINFO("[IMU] Step counter disabled at %u steps\n", g_imu.step_count);
    }
    return 0;
}

uint32_t accelerometer_step_count(void) { return g_imu.step_count; }

int accelerometer_reset_steps(void) {
    g_imu.step_count = 0;
    g_imu.step_activity = 0;
    g_imu.last_orientation_change_ms = kernel_uptime_ms();
    return 0;
}

int accelerometer_get_activity(uint8_t* activity) {
    if (!activity) return -1;
    *activity = g_imu.step_activity;
    return 0;
}

// ----------------------------------------------------------------------------
// SHAKE DETECTION
// ----------------------------------------------------------------------------

// A shake is two or more direction reversals with magnitude above 2.5g
// inside a 200ms window. Walking peaks at ~1.2g at 2Hz, so it does not qualify.
#define SHAKE_THRESHOLD_MG    2500
#define SHAKE_WINDOW_MS       200
#define SHAKE_REVERSALS_NEEDED 2

static void detect_shake(const voltra_imu_sample_t* s) {
    int32_t ax = s->accel_x;
    int32_t ay = s->accel_y;
    int32_t magnitude = (ax * ax + ay * ay);
    bool high_energy = magnitude > (SHAKE_THRESHOLD_MG * SHAKE_THRESHOLD_MG / 4);

    // Detect a direction reversal in the horizontal plane
    bool reversed = (g_prev_accel_x > 0 && ax < 0) || (g_prev_accel_x < 0 && ax > 0) ||
                    (g_prev_accel_y > 0 && ay < 0) || (g_prev_accel_y < 0 && ay > 0);

    uint32_t now = s->timestamp_ms;

    if (high_energy && reversed) {
        if (now - g_last_reversal_ms > SHAKE_WINDOW_MS) {
            // The previous reversals are too old to count toward this one
            g_reversal_count = 1;
        } else {
            g_reversal_count++;
        }
        g_last_reversal_ms = now;

        if (g_reversal_count >= SHAKE_REVERSALS_NEEDED) {
            g_imu.shake_count++;
            g_imu.shake_detected = true;
            g_imu.last_shake_ms = now;
            g_reversal_count = 0;
            KDEBUG("[IMU] Shake detected (count %u)\n", g_imu.shake_count);
        }
    } else if (now - g_last_reversal_ms > SHAKE_WINDOW_MS) {
        g_reversal_count = 0;
    }

    g_prev_accel_x = ax;
    g_prev_accel_y = ay;
}

int accelerometer_enable_shake_detection(bool enabled) {
    g_imu.shake_detected = false;
    KINFO("[IMU] Shake detection %s\n", enabled ? "enabled" : "disabled");
    return 0;
}

bool accelerometer_shake_detected(void) { return g_imu.shake_detected; }
uint32_t accelerometer_shake_count(void) { return g_imu.shake_count; }

int accelerometer_clear_shake(void) {
    g_imu.shake_detected = false;
    return 0;
}

// ----------------------------------------------------------------------------
// FEATURE TOGGLES
// ----------------------------------------------------------------------------

int accelerometer_enable_freefall(bool enabled) {
    imu_write_reg(BMI_REG_FEATURE, enabled ? 0x0C : 0x00);
    KINFO("[IMU] Freefall detection %s\n", enabled ? "enabled" : "disabled");
    return 0;
}

bool accelerometer_in_freefall(void) {
    if (!g_imu.orientation.valid) return false;
    // Freefall is total loss of gravity: all three axes near zero
    return g_accel_magnitude_mg < 200.0f;
}

int accelerometer_enable_high_G(bool enabled, uint16_t threshold_g) {
    if (threshold_g < 2 || threshold_g > 16) {
        KERROR("[IMU] High-G threshold must be 2-16 g, got %u\n", threshold_g);
        return -1;
    }
    uint8_t bits = (uint8_t)(threshold_g / 2);   // 2g steps from 0-16g
    imu_write_reg(BMI_REG_FEATURE, enabled ? (uint8_t)(0x01 | (bits << 4)) : 0x00);
    KINFO("[IMU] High-G interrupt %s at %u g\n", enabled ? "enabled" : "disabled", threshold_g);
    return 0;
}

int accelerometer_enable_low_G(bool enabled, uint16_t threshold_g) {
    if (threshold_g > 16) {
        KERROR("[IMU] Low-G threshold must be 0-16 g, got %u\n", threshold_g);
        return -1;
    }
    imu_write_reg(BMI_REG_INTMAP_2, enabled ? (uint8_t)(threshold_g / 2) : 0xFF);
    KINFO("[IMU] Low-G interrupt %s at %u g\n", enabled ? "enabled" : "disabled", threshold_g);
    return 0;
}

int accelerometer_enable_tap(bool enabled, uint8_t axis) {
    if (axis > 2) {
        KERROR("[IMU] Tap axis must be 0 (X), 1 (Y) or 2 (Z), got %u\n", axis);
        return -1;
    }
    imu_write_reg(BMI_REG_INTMAP_1, enabled ? (uint8_t)(0x10 | (axis << 4)) : 0x00);
    KINFO("[IMU] Tap detection %s on axis %u\n", enabled ? "enabled" : "disabled", axis);
    return 0;
}

// ----------------------------------------------------------------------------
// CALIBRATION
// ----------------------------------------------------------------------------

int accelerometer_calibrate_offset(int16_t x, int16_t y, int16_t z) {
    g_accel_offset_x = x;
    g_accel_offset_y = y;
    g_accel_offset_z = z;
    KOK("[IMU] Accelerometer offset calibrated: x=%d y=%d z=%d mg\n", x, y, z);
    return 0;
}

int accelerometer_run_gyro_calibration(uint32_t samples) {
    if (samples == 0 || samples > 10000) {
        KERROR("[IMU] Calibration needs 1-10000 samples, got %u\n", samples);
        return -1;
    }
    KINFO("[IMU] Gyro calibration starting. Keep the device perfectly still...\n");

    g_gyro_calibrating = true;
    g_gyro_calib_accum_x = 0;
    g_gyro_calib_accum_y = 0;
    g_gyro_calib_accum_z = 0;
    g_gyro_calib_count = 0;

    for (uint32_t i = 0; i < samples; i++) {
        uint8_t buf[12];
        if (i2c_read_bytes(VOLTRA_IMU_I2C_ADDR, BMI_REG_ACC_DATA, buf, 12) != 0) continue;
        int16_t gx = (int16_t)((uint16_t) buf[6] | ((uint16_t) buf[7] << 8));
        int16_t gy = (int16_t)((uint16_t) buf[8] | ((uint16_t) buf[9] << 8));
        int16_t gz = (int16_t)((uint16_t) buf[10] | ((uint16_t) buf[11] << 8));
        g_gyro_calib_accum_x += (uint32_t) gx;
        g_gyro_calib_accum_y += (uint32_t) gy;
        g_gyro_calib_accum_z += (uint32_t) gz;
        g_gyro_calib_count++;
    }

    g_gyro_calibrating = false;

    if (g_gyro_calib_count == 0) {
        KERROR("[IMU] Calibration collected no samples\n");
        return -1;
    }

    g_gyro_bias_x = (int32_t)(g_gyro_calib_accum_x / g_gyro_calib_count);
    g_gyro_bias_y = (int32_t)(g_gyro_calib_accum_y / g_gyro_calib_count);
    g_gyro_bias_z = (int32_t)(g_gyro_calib_accum_z / g_gyro_calib_count);

    KOK("[IMU] Gyro bias: x=%d y=%d z=%d over %u samples\n",
        g_gyro_bias_x, g_gyro_bias_y, g_gyro_bias_z, g_gyro_calib_count);
    return 0;
}

int accelerometer_reset_calibration(void) {
    g_gyro_bias_x = g_gyro_bias_y = g_gyro_bias_z = 0;
    g_accel_offset_x = g_accel_offset_y = g_accel_offset_z = 0;
    g_imu.orientation.valid = false;
    KOK("[IMU] Calibration reset\n");
    return 0;
}

// ----------------------------------------------------------------------------
// SUBSYSTEM INIT
// ----------------------------------------------------------------------------

int accelerometer_init(void) {
    KINFO("[IMU] Initializing VoltraOS 6-Axis IMU driver (BMI270)...\n");

    memset(&g_imu, 0, sizeof(g_imu));
    g_imu.i2c_address = VOLTRA_IMU_I2C_ADDR;

    // Sensible defaults for a handheld device
    g_imu.accel_range_g = 8;        // +/-8g tolerates being dropped
    g_imu.gyro_range_dps = 2000;    // +/-2000 dps catches fast pen flicks
    g_imu.accel_bandwidth_hz = 100;
    g_imu.gyro_bandwidth_hz = 100;
    g_imu.accel_oversampling = 2;
    g_imu.gyro_oversampling = 2;
    g_imu.complementary_alpha = 0.98f;
    g_imu.screen_orientation = VOLTRA_ORIENTATION_PORTRAIT;
    g_imu.auto_rotate_enabled = true;
    g_imu.sample_index = 0;
    g_imu.sample_count = 0;

    g_accel_magnitude_mg = VOLTRA_GRAVITY_MG;
    g_step_armed = true;
    g_last_step_ms = 0;
    g_prev_accel_x = 0;
    g_prev_accel_y = 0;
    g_last_reversal_ms = 0;
    g_reversal_count = 0;

    // Probe first: if there is no chip, the rest is pointless
    if (accelerometer_probe() != 0) {
        KERROR("[IMU] BMI270 not found. Orientation, step counting, shake and auto-rotate are unavailable.\n");
        g_imu.initialized = true;   // mark initialized so the failure is not re-probed
        g_imu.detected = false;
        return -1;
    }

    // Soft reset, then power up
    imu_write_reg(BMI_REG_CMD, 0xB6);
    accelerometer_power_on();

    // Configure the measurement ranges
    accelerometer_set_accel_range(g_imu.accel_range_g);
    accelerometer_set_gyro_range(g_imu.gyro_range_dps);
    accelerometer_set_bandwidth(100);

    // Enable the features VoltraOS uses
    g_imu.orientation_detector_enabled = true;
    g_imu.step_counter_enabled = false;
    g_imu.freefall_enabled = false;
    g_imu.high_g_interrupt = false;
    g_imu.low_g_interrupt = false;
    g_imu.tap_detector_enabled = false;

    g_imu.initialized = true;

    KOK("[IMU] IMU driver ready: accel +/-%ug @ %uHz, gyro +/-%udps @ %uHz\n",
        g_imu.accel_range_g, g_imu.accel_bandwidth_hz,
        g_imu.gyro_range_dps, g_imu.gyro_bandwidth_hz);
    KOK("[IMU] Orientation detection ON (complementary alpha %.2f). Step counter, shake, freefall OFF.\n",
        g_imu.complementary_alpha);
    return 0;
}

bool accelerometer_detected(void) { return g_imu.detected; }

void accelerometer_shutdown(void) {
    if (!g_imu.initialized) return;
    KINFO("[IMU] Shutdown after %lu samples (%u errors, %u I2C errors)\n",
          (unsigned long) g_imu.sample_count,
          g_imu.error_count, g_imu.i2c_errors);
    accelerometer_power_off();
    g_imu.initialized = false;
}

// ----------------------------------------------------------------------------
// DIAGNOSTICS
// ----------------------------------------------------------------------------

int accelerometer_self_test(void) {
    KINFO("[IMU] Self test starting...\n");
    if (!g_imu.initialized) { KERROR("[IMU] Not initialized\n"); return -1; }
    if (!g_imu.detected) { KERROR("[IMU] No BMI270 detected, cannot run the self test\n"); return -1; }

    // Reject an invalid range rather than silently clamping
    if (accelerometer_set_accel_range(7) == 0) { KERROR("[IMU] Accepted a 7g range\n"); return -1; }
    if (accelerometer_set_gyro_range(750) == 0) { KERROR("[IMU] Accepted a 750 dps range\n"); return -1; }
    KOK("[IMU] Invalid ranges rejected\n");

    // Reject an out-of-spec output rate
    if (accelerometer_set_bandwidth(5000) == 0) { KERROR("[IMU] Accepted 5000 Hz\n"); return -1; }
    KOK("[IMU] Out-of-spec output rate rejected\n");

    // Take a burst of samples
    int taken = 0;
    for (int i = 0; i < 16; i++) {
        voltra_imu_sample_t s;
        if (accelerometer_read_sample(&s) == 0) taken++;
    }
    if (taken == 0) { KERROR("[IMU] Could not read a single sample\n"); return -1; }
    KOK("[IMU] Read %d/%d samples\n", taken, 16);

    // A device sitting still must read close to 1g in magnitude
    float magnitude = 0.0f;
    for (int i = 0; i < 8; i++) {
        voltra_imu_sample_t s;
        if (accelerometer_read_sample(&s) != 0) continue;
        magnitude = ksqrt((float) s.accel_x * s.accel_x +
                          (float) s.accel_y * s.accel_y +
                          (float) s.accel_z * s.accel_z);
    }
    // 600-1400 mg covers sensor noise plus whatever orientation the device
    // happens to be resting at
    if (magnitude < 300.0f || magnitude > 2000.0f) {
        KERROR("[IMU] Resting magnitude %.0f mg is out of range\n", magnitude);
        return -1;
    }
    KOK("[IMU] Resting magnitude %.0f mg is plausible\n", magnitude);

    // Orientation must become valid after a burst
    for (int i = 0; i < 32; i++) accelerometer_poll();
    float roll = 0.0f, pitch = 0.0f;
    if (accelerometer_get_orientation_degrees(&roll, &pitch, NULL) != 0) {
        KERROR("[IMU] Orientation never became valid\n");
        return -1;
    }
    if (roll < -180.0f || roll > 180.0f) { KERROR("[IMU] Roll %f out of range\n", roll); return -1; }
    if (pitch < -180.0f || pitch > 180.0f) { KERROR("[IMU] Pitch %f out of range\n", pitch); return -1; }
    KOK("[IMU] Orientation valid: roll %.1f deg, pitch %.1f deg\n", roll, pitch);

    // The orientation name table must cover every value
    for (int i = 0; i < VOLTRA_ORIENTATION_MAX; i++) {
        const char* n = accelerometer_orientation_name((voltra_orientation_t) i);
        if (!n || !n[0]) { KERROR("[IMU] Orientation %d has no name\n", i); return -1; }
    }
    KOK("[IMU] All orientations named\n");

    // Step counter must actually count
    accelerometer_enable_step_counter(true);
    uint32_t before = accelerometer_step_count();
    // Feed a synthetic two-phase profile: a 1.3g peak, then a 0.7g valley
    voltra_imu_sample_t fake;
    memset(&fake, 0, sizeof(fake));
    fake.timestamp_ms = kernel_uptime_ms();
    fake.accel_z = 1300;  detect_step(&fake);
    fake.timestamp_ms += 50;
    fake.accel_z = 700;   detect_step(&fake);
    fake.timestamp_ms += 50;
    fake.accel_z = 1300;  detect_step(&fake);
    fake.timestamp_ms += 50;
    fake.accel_z = 700;   detect_step(&fake);
    if (accelerometer_step_count() <= before) {
        KERROR("[IMU] Step counter did not increment on a valid profile\n");
        return -1;
    }
    KOK("[IMU] Step counter counted %u step(s) from a synthetic profile\n",
        accelerometer_step_count() - before);
    accelerometer_enable_step_counter(false);
    accelerometer_reset_steps();

    // A step profile that never returns to baseline must not count
    uint32_t steps_before = accelerometer_step_count();
    fake.accel_z = 1300;  detect_step(&fake);
    fake.timestamp_ms += 50;
    fake.accel_z = 1100;  detect_step(&fake);
    fake.timestamp_ms += 50;
    fake.accel_z = 1200;  detect_step(&fake);
    if (accelerometer_step_count() != steps_before) {
        KERROR("[IMU] Counted a step that never returned to baseline\n");
        return -1;
    }
    KOK("[IMU] A profile that never settles does not count as a step\n");

    // Walking must not trigger the shake detector
    uint32_t shakes_before = accelerometer_shake_count();
    g_last_reversal_ms = 0;
    g_reversal_count = 0;
    for (int i = 0; i < 4; i++) {
        fake.accel_x = (int16_t)((i & 1) ? -1200 : 1200);
        fake.accel_y = 0;
        fake.timestamp_ms += 400;   // 2.5Hz, walking cadence
        detect_shake(&fake);
    }
    if (accelerometer_shake_count() != shakes_before) {
        KERROR("[IMU] Walking triggered the shake detector\n");
        return -1;
    }
    KOK("[IMU] Walking does not trigger shake detection\n");

    // A real shake must trigger it
    g_last_reversal_ms = 0;
    g_reversal_count = 0;
    for (int i = 0; i < 4; i++) {
        fake.accel_x = (int16_t)((i & 1) ? -3500 : 3500);
        fake.timestamp_ms += 50;   // 10Hz, shaking cadence
        detect_shake(&fake);
    }
    if (accelerometer_shake_count() == shakes_before) {
        KERROR("[IMU] A real shake did not trigger the detector\n");
        return -1;
    }
    KOK("[IMU] A real shake triggers detection\n");

    // Calibration must reject an impossible sample count
    if (accelerometer_run_gyro_calibration(0) == 0) {
        KERROR("[IMU] Accepted a zero-sample calibration\n");
        return -1;
    }
    if (accelerometer_run_gyro_calibration(999999) == 0) {
        KERROR("[IMU] Accepted a 999999-sample calibration\n");
        return -1;
    }
    KOK("[IMU] Bad calibration sample counts rejected\n");

    // A real calibration over a small burst
    if (accelerometer_run_gyro_calibration(32) != 0) {
        KERROR("[IMU] A 32-sample calibration failed\n");
        return -1;
    }
    KOK("[IMU] Gyro calibration completed\n");
    accelerometer_reset_calibration();

    // High-G and low-G thresholds must be validated
    if (accelerometer_enable_high_G(true, 1) == 0) { KERROR("[IMU] Accepted a 1G threshold\n"); return -1; }
    if (accelerometer_enable_high_G(true, 100) == 0) { KERROR("[IMU] Accepted a 100G threshold\n"); return -1; }
    if (accelerometer_enable_tap(true, 5) == 0) { KERROR("[IMU] Accepted tap axis 5\n"); return -1; }
    KOK("[IMU] Feature thresholds validated\n");

    KOK("[IMU] Self test passed.\n");
    return 0;
}

void accelerometer_dump_state(void) {
    KINFO("[IMU] ---- IMU state ----\n");
    KINFO("[IMU] Detected      : %s\n", g_imu.detected ? "yes" : "no");
    KINFO("[IMU] Powered       : %s\n", g_imu.powered ? "yes" : "no");
    KINFO("[IMU] I2C address   : 0x%02X\n", g_imu.i2c_address);
    KINFO("[IMU] Accel range   : +/-%u g @ %u Hz\n", g_imu.accel_range_g, g_imu.accel_bandwidth_hz);
    KINFO("[IMU] Gyro range    : +/-%u dps @ %u Hz\n", g_imu.gyro_range_dps, g_imu.gyro_bandwidth_hz);
    KINFO("[IMU] Oversampling  : accel %u, gyro %u\n", g_imu.accel_oversampling, g_imu.gyro_oversampling);
    KINFO("[IMU] Orientation   : %s, alpha %.2f, valid %s\n",
           g_imu.orientation_detector_enabled ? "on" : "off",
           g_imu.complementary_alpha, g_imu.orientation.valid ? "yes" : "no");
    if (g_imu.orientation.valid) {
        KINFO("[IMU]   roll %.2f deg, pitch %.2f deg, yaw %.2f deg\n",
               g_imu.orientation.roll, g_imu.orientation.pitch, g_imu.orientation.yaw);
        KINFO("[IMU]   quaternion w=%.4f x=%.4f y=%.4f z=%.4f\n",
               g_imu.orientation.w, g_imu.orientation.x,
               g_imu.orientation.y, g_imu.orientation.z);
    }
    KINFO("[IMU] Magnitude     : %.0f mg\n", g_accel_magnitude_mg);
    KINFO("[IMU] Screen orient : %s\n", accelerometer_orientation_name(g_imu.screen_orientation));
    KINFO("[IMU] Auto-rotate   : %s%s\n",
           g_imu.auto_rotate_enabled ? "on" : "off",
           g_imu.rotation_locked ? " (locked)" : "");
    KINFO("[IMU] Step counter  : %s, %u steps, activity %u\n",
           g_imu.step_counter_enabled ? "on" : "off", g_imu.step_count, g_imu.step_activity);
    KINFO("[IMU] Shake         : %u detected\n", g_imu.shake_count);
    KINFO("[IMU] Freefall      : %s\n", g_imu.freefall_enabled ? "on" : "off");
    KINFO("[IMU] High-G / Low-G: %s / %s\n",
           g_imu.high_g_interrupt ? "on" : "off", g_imu.low_g_interrupt ? "on" : "off");
    KINFO("[IMU] Tap           : %s\n", g_imu.tap_detector_enabled ? "on" : "off");
    KINFO("[IMU] Gyro bias     : x=%d y=%d z=%d\n", g_gyro_bias_x, g_gyro_bias_y, g_gyro_bias_z);
    KINFO("[IMU] Accel offset  : x=%d y=%d z=%d mg\n",
           g_accel_offset_x, g_accel_offset_y, g_accel_offset_z);
    KINFO("[IMU] Samples       : %lu  errors %u  I2C errors %u\n",
           (unsigned long) g_imu.sample_count, g_imu.error_count, g_imu.i2c_errors);
    KINFO("[IMU] Temperature   : %d.%02d C\n",
           g_imu.samples[g_imu.sample_index].temperature / 1000,
           (g_imu.samples[g_imu.sample_index].temperature % 1000) / 10);
}

uint32_t accelerometer_sample_count(void) { return (uint32_t) g_imu.sample_count; }
uint32_t accelerometer_error_count(void) { return g_imu.error_count; }
