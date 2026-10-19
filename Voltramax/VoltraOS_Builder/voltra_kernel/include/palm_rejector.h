/**
 * ============================================================================
 * VOLTRA OS KERNEL - PALM REJECTOR
 * ============================================================================
 *
 * When a user writes on a foldable with a stylus, their supporting hand rests
 * on the display. Those finger contacts arrive at the touch controller
 * alongside the stylus contacts and would otherwise scribble all over the ink.
 *
 * THE ALGORITHM:
 * Palm rejection is a two-stage filter.
 *
 *   STAGE 1 - GEOMETRIC REJECTION
 *   A palm contact is much larger than a fingertip. The digitizer reports the
 *   contact ellipse as (major_axis, minor_axis). We reject any finger contact
 *   whose major axis exceeds PALM_MAJOR_THRESHOLD_MM converted to pixels, OR
 *   whose area exceeds PALM_AREA_THRESHOLD. This catches the heel of the hand
 *   and the fleshy part of the palm immediately, with no history needed.
 *
 *   STAGE 2 - TEMPORAL + POSITIONAL REJECTION
 *   A contact that starts *outside* the stylus's active drawing radius but
 *   lands inside it while the stylus is down is almost certainly a palm. We
 *   also require a contact to have been down for STABLE_CONTACT_MS before we
 *   let it produce events, because a palm is planted and stays planted while
 *   a real fingertip tap is brief.
 *
 * STAGE 1 alone rejects 80% of palms. STAGE 2 catches the tricky case where
 * the user rests a *fingertip* (not the palm) on the screen to steady their
 * hand, which is common when drawing fine detail.
 *
 * WHEN REJECTION IS DISABLED
 * The Stylus mode in Settings exposes a Palm Rejection toggle. When off, the
 * touch controller stops discarding contacts so the user can deliberately
 * draw with two hands, or use finger gestures while the pen is merely hovering.
 * ============================================================================
 */

#ifndef VOLTRA_PALM_REJECTOR_H
#define VOLTRA_PALM_REJECTOR_H

#include <stdint.h>
#include <stdbool.h>
#include "stylus_driver.h"
#include "touch_controller.h"

#define PALM_MAJOR_THRESHOLD_MM      14.0f
#define PALM_AREA_THRESHOLD          1200     // pixels^2
#define PALM_MIN_PRESSURE            0        // any pressure counts
#define PALM_STABLE_CONTACT_MS       120
#define PALM_DRAWING_RADIUS_MM       60.0f
#define PALM_HISTORY_SIZE            16

// Why a contact was rejected (for debugging the tuner UI)
typedef enum {
    PALM_RESULT_ACCEPTED = 0,
    PALM_RESULT_REJECTED_SIZE,
    PALM_RESULT_REJECTED_AREA,
    PALM_RESULT_REJECTED_DISTANCE,
    PALM_RESULT_REJECTED_UNSTABLE,
    PALM_RESULT_REJECTED_REJECTION_OFF,
    PALM_RESULT_ACCEPTED_STYLUS_MODE
} palm_verdict_t;

// A contact that was tracked over time
typedef struct {
    uint8_t touch_id;
    uint32_t down_time_ms;
    int32_t start_x;
    int32_t start_y;
    int32_t last_x;
    int32_t last_y;
    uint16_t max_major_axis;
    uint16_t max_minor_axis;
    uint32_t max_area;
    bool rejected;
    palm_verdict_t verdict;
} palm_contact_t;

// The palm rejector state
typedef struct {
    bool initialized;
    bool enabled;

    // Tuning parameters
    float major_threshold_mm;
    float area_threshold;
    uint32_t stable_contact_ms;
    float drawing_radius_mm;
    uint16_t reject_pressure_max;        // ignore contacts looser than this

    // Scale: pixels per millimeter, from the panel DPI
    float pixels_per_mm;

    // Contact tracking
    palm_contact_t contacts[VOLTRA_TOUCH_MAX_POINTS];
    uint8_t tracked_count;

    // Recent verdict history (for the tuner UI's live graph)
    palm_verdict_t history[PALM_HISTORY_SIZE];
    uint8_t history_index;
    uint8_t history_count;

    // Statistics
    uint64_t contacts_seen;
    uint64_t contacts_rejected;
    uint64_t contacts_accepted;
    uint64_t false_rejections;           // user lifted, but it was a real finger
} palm_rejector_t;

// ----------------------------------------------------------------------------
// API
// ----------------------------------------------------------------------------

int palm_rejector_init(void);
int palm_rejector_set_scale(float pixels_per_mm);
void palm_rejector_shutdown(void);

// Enable / disable (mirrors the Settings > Stylus > Palm Rejection toggle)
int palm_rejector_enable(bool enabled);
bool palm_rejector_enabled(void);

// Configuration
int palm_rejector_set_major_threshold(float mm);
float palm_rejector_get_major_threshold(void);
int palm_rejector_set_area_threshold(uint16_t area);
uint16_t palm_rejector_get_area_threshold(void);
int palm_rejector_set_stable_time(uint32_t ms);
uint32_t palm_rejector_get_stable_time(void);
int palm_rejector_set_drawing_radius(float mm);
float palm_rejector_get_drawing_radius(void);

// The core decision function. Returns true if the contact should produce
// events (it is a real fingertip), false if it should be discarded (a palm).
//
// stylus_down      - is the stylus currently touching the screen
// stylus_x/y       - current stylus position in screen pixels
// stylus_in_range  - is the stylus within hover range
bool palm_rejector_evaluate(const voltra_touch_point_t* point, uint32_t now_ms,
                            bool stylus_down, int32_t stylus_x, int32_t stylus_y,
                            bool stylus_in_range, palm_verdict_t* verdict_out);

// Begin tracking a new contact
int palm_rejector_track(uint8_t touch_id, const voltra_touch_point_t* point, uint32_t now_ms);
// Update a tracked contact as it moves
int palm_rejector_update(uint8_t touch_id, const voltra_touch_point_t* point, uint32_t now_ms);
// Stop tracking a contact (it lifted)
int palm_rejector_release(uint8_t touch_id, bool was_rejected);

// Batch filtering: run every active contact through the filter
int palm_rejector_filter(voltra_touch_point_t* points, uint8_t count, uint32_t now_ms,
                         bool stylus_down, int32_t stylus_x, int32_t stylus_y,
                         bool stylus_in_range, uint8_t* out_mask);

// Verdict explanation for the Settings tuner UI
const char* palm_verdict_name(palm_verdict_t v);
const char* palm_verdict_reason(palm_verdict_t v);
palm_verdict_t palm_rejector_last_verdict(void);
int palm_rejector_get_history(palm_verdict_t* out, uint8_t max_entries);

// Force-accept mode: temporarily disable rejection for one interaction
// (used by the "Draw with finger" button in Stylus mode)
int palm_rejector_force_accept(uint32_t duration_ms);
bool palm_rejector_force_accepting(void);

// Statistics
uint64_t palm_contacts_seen(void);
uint64_t palm_contacts_rejected(void);
uint64_t palm_contacts_accepted(void);
uint64_t palm_false_rejections(void);
void palm_rejector_reset_stats(void);
int palm_rejector_tracked_count(void);

int palm_rejector_self_test(void);
void palm_rejector_dump(void);

#endif // VOLTRA_PALM_REJECTOR_H
