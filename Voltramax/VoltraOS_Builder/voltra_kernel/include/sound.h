/**
 * ============================================================================
 * VOLTRA OS KERNEL - AUDIO SUBSYSTEM (sound_init)
 * ============================================================================
 *
 * VoltraOS needs real audio for a 5-in-1 device: the TV mode plays Dolby
 * Atmos content through the TV's optical output, the Tablet mode drives stereo
 * speakers, and the Stylus mode does low-latency pen-click feedback through
 * the same HDA controller.
 *
 * ARCHITECTURE:
 * 1. AC'97 / Intel HDA register-level driver
 * 2. A buffer queue so the compositor can queue PCM frames without blocking
 * 3. DMA descriptors for zero-copy playback
 * 4. A software mixer that blends multiple audio streams (UI sounds, media,
 *    system alerts) into one output buffer
 *
 * The mixer is the key piece: Windows/Linux desktops all have one, and without
 * it a boot chime would cut off the first millisecond of a video.
 * ============================================================================
 */

#ifndef VOLTRA_SOUND_H
#define VOLTRA_SOUND_H

#include <stdint.h>
#include <stdbool.h>

// Audio format constants
#define VOLTRA_SAMPLE_RATE_44100   44100
#define VOLTRA_SAMPLE_RATE_48000   48000
#define VOLTRA_SAMPLE_RATE_96000   96000

#define VOLTRA_CHANNELS_MONO       1
#define VOLTRA_CHANNELS_STEREO     2
#define VOLTRA_CHANNELS_5POINT1    6

#define VOLTRA_BITS_PER_SAMPLE_16  16
#define VOLTRA_BITS_PER_SAMPLE_24  24
#define VOLTRA_BITS_PER_SAMPLE_32  32

// Mixer stream IDs (the OS routes apps into one of these)
typedef enum {
    VOLTRA_STREAM_SYSTEM = 0,    // UI clicks, notifications, boot chime
    VOLTRA_STREAM_MEDIA,         // Music, video, game audio
    VOLTRA_STREAM_ALERT,         // Alarms, warnings, ringtones
    VOLTRA_STREAM_COMM,          // Voice calls, XakChat, recording
    VOLTRA_STREAM_MAX
} voltra_stream_t;

// Playback / capture state
typedef enum {
    VOLTRA_AUDIO_CLOSED = 0,
    VOLTRA_AUDIO_PREPARED,
    VOLTRA_AUDIO_RUNNING,
    VOLTRA_AUDIO_PAUSED,
    VOLTRA_AUDIO_ERROR
} voltra_audio_state_t;

// PCM sample format
typedef struct {
    uint32_t sample_rate;
    uint16_t channels;
    uint16_t bits_per_sample;
    uint32_t buffer_frames;      // frames per buffer
} voltra_pcm_format_t;

// A handle returned when a stream is opened
typedef struct voltra_stream_handle {
    voltra_stream_t stream_id;
    int fd;
    voltra_audio_state_t state;
    voltra_pcm_format_t format;
    uint32_t queued_frames;
    uint32_t played_frames;
    bool is_looping;
    void* dma_buffer;
    uint32_t dma_buffer_frames;
    struct voltra_stream_handle* next;
} voltra_stream_handle_t;

// The root audio device (one per HDA codec)
typedef struct {
    bool initialized;
    uint16_t vendor_id;
    uint16_t device_id;
    uint32_t bar_base;
    uint32_t bar_length;

    voltra_pcm_format_t format;
    voltra_audio_state_t state;

    uint8_t master_volume;        // 0-100
    uint8_t stream_volume[VOLTRA_STREAM_MAX];
    bool muted;
    bool capture_muted;

    // Mixer output buffer (interleaved samples the hardware consumes)
    int32_t* mixer_buffer;
    uint32_t mixer_frames;
    uint32_t mixer_write_pos;

    // Open stream list
    voltra_stream_handle_t* streams;

    // Statistics
    uint64_t total_frames_played;
    uint64_t total_bytes_written;
    uint32_t underrun_count;
    uint32_t overrun_count;
    uint32_t irq_count;
} voltra_audio_device_t;

// ----------------------------------------------------------------------------
// Subsystem API
// ----------------------------------------------------------------------------

// Initialize the audio subsystem and probe for an audio controller
int sound_init(void);

// Query / set the device PCM format
int sound_set_format(const voltra_pcm_format_t* format);
voltra_pcm_format_t sound_get_format(void);

// Stream lifecycle
voltra_stream_handle_t* sound_open_stream(voltra_stream_t stream_id);
int sound_close_stream(voltra_stream_handle_t* handle);
int sound_prepare_stream(voltra_stream_handle_t* handle);
int sound_start_stream(voltra_stream_handle_t* handle);
int sound_stop_stream(voltra_stream_handle_t* handle);
int sound_pause_stream(voltra_stream_handle_t* handle);
int sound_reset_stream(voltra_stream_handle_t* handle);

// Playback: queue PCM frames into the stream's DMA buffer
int sound_write(voltra_stream_handle_t* handle, const void* data, uint32_t bytes);
int sound_play_buffer(voltra_stream_handle_t* handle, const void* data, uint32_t bytes);

// One-shot helpers for system sounds
int sound_play_wav(const char* path);
int sound_play_tone(uint16_t frequency_hz, uint32_t duration_ms);
int sound_play_chime(void);
int sound_play_click(void);
int sound_play_notification(void);
int sound_play_error(void);
int sound_play_boot(void);

// Volume control
int sound_set_master_volume(uint8_t volume);
uint8_t sound_get_master_volume(void);
int sound_set_stream_volume(voltra_stream_t stream_id, uint8_t volume);
uint8_t sound_get_stream_volume(voltra_stream_t stream_id);

// Mute control (privacy: hardware mic kill)
int sound_mute(void);
int sound_unmute(void);
int sound_mute_capture(void);       // Mic kill for the Privacy page
int sound_unmute_capture(void);
bool sound_is_muted(void);
bool sound_is_capture_muted(void);

// Mixer: run once per audio IRQ to blend all streams into the hardware buffer
int sound_mix(void);
int sound_fill_mixer(void);
int sound_pump(voltra_stream_handle_t* handle);

// Capture (microphone) for voice commands
int sound_start_capture(void);
int sound_stop_capture(void);
int sound_read_capture(void* buffer, uint32_t bytes);

// Device state and stats
voltra_audio_state_t sound_state(void);
uint64_t sound_frames_played(void);
uint32_t sound_underruns(void);
uint32_t sound_overruns(void);
int sound_get_device(voltra_audio_device_t** out);

// Power management
int sound_suspend(void);
int sound_resume(void);
void sound_shutdown(void);

// Testing / diagnostics
int sound_self_test(void);
void sound_dump_state(void);
int sound_stream_count(void);

#endif // VOLTRA_SOUND_H
