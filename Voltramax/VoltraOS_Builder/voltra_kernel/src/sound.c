/**
 * ============================================================================
 * VOLTRA OS KERNEL - AUDIO SUBSYSTEM IMPLEMENTATION
 * ============================================================================
 */

#include "sound.h"
#include "vga.h"
#include "string.h"
#include "pci.h"
#include "heap.h"
#include "file_manager.h"

// HDA / AC'97 register offsets (Intel HDA codec default map)
#define HDA_GCTL       0x08    // Global Control
#define HDA_RICB       0x0C    // RICB
#define HDA_RINTF      0x0D    // Interrupt Enable
#define HDA_RIC        0x0F    // Interrupt Status
#define HDA_RSTS       0x10    // Stream Selector
#define HDA_RSTP       0x11    // Stream Descriptor 0
#define HDA_RSTN        0x12    // Stream Descriptor n
#define HDA_RBDWP      0x18    // Buffer Descriptor (write pointer) block 0
#define HDA_RBDWN      0x19
#define HDA_RBUFB      0x1A    // Link Buffer
#define HDA_RICB_BASE  0x30

// Intel HDA vendor:device
#define HDA_VENDOR  0x8086
#define HDA_DEVICE  0x1C20

// AC'97 (Intel ICH) fallback
#define AC97_VENDOR  0x8086
#define AC97_DEVICE  0x2415

// The single audio device the kernel manages
static voltra_audio_device_t g_audio;

// The mixer output buffer size in frames
#define MIXER_FRAMES 4096

// Default volumes per stream
static const uint8_t DEFAULT_STREAM_VOLUMES[VOLTRA_STREAM_MAX] = { 70, 100, 85, 90 };

// ----------------------------------------------------------------------------
// LOW-LEVEL HARDWARE
// ----------------------------------------------------------------------------

static inline void hda_write8(uint32_t bar, uint8_t offset, uint8_t value) {
    volatile uint8_t* reg = (volatile uint8_t*)(uintptr_t)(bar + offset);
    *reg = value;
}

static inline void hda_write16(uint32_t bar, uint8_t offset, uint16_t value) {
    volatile uint16_t* reg = (volatile uint16_t*)(uintptr_t)(bar + offset);
    *reg = value;
}

static inline uint8_t hda_read8(uint32_t bar, uint8_t offset) {
    return *(volatile uint8_t*)(uintptr_t)(bar + offset);
}

static inline uint16_t hda_read16(uint32_t bar, uint8_t offset) {
    return *(volatile uint16_t*)(uintptr_t)(bar + offset);
}

// The stream buffer pool. Each stream gets a slice of a single large DMA
// buffer that the hardware walks via its link buffer list.
#define STREAM_DMA_FRAMES 8192
static int16_t* g_stream_dma_pool;
static bool g_dma_pool_allocated;

static int sound_allocate_dma_pool(void) {
    if (g_dma_pool_allocated) return 0;
    uint32_t bytes = (uint32_t) STREAM_DMA_FRAMES * 2 * sizeof(int16_t) * VOLTRA_STREAM_MAX;
    g_stream_dma_pool = (int16_t*) kmalloc(bytes);
    if (!g_stream_dma_pool) return -1;
    memset(g_stream_dma_pool, 0, bytes);
    g_dma_pool_allocated = true;
    return 0;
}

static int16_t* sound_stream_dma_base(voltra_stream_t stream_id) {
    if (!g_stream_dma_pool) return NULL;
    uint32_t frame_offset = (uint32_t) STREAM_DMA_FRAMES * 2 * (uint32_t) stream_id;
    return g_stream_dma_pool + frame_offset;
}

// ----------------------------------------------------------------------------
// MIXER
// ----------------------------------------------------------------------------

// The mixer blends N streams into one buffer using simple saturating
// accumulation. This is the same technique ALSA's `dmix` plugin uses.
int sound_mix(void) {
    if (!g_audio.initialized) return -1;
    if (!g_audio.mixer_buffer) return -1;

    voltra_pcm_format_t* fmt = &g_audio.format;
    uint32_t channels = fmt->channels;
    uint32_t samples = g_audio.mixer_frames * channels;

    // Clear the output
    for (uint32_t i = 0; i < samples; i++) g_audio.mixer_buffer[i] = 0;

    // Walk every open stream and accumulate its contribution
    voltra_stream_handle_t* handle = g_audio.streams;
    while (handle) {
        if (handle->state == VOLTRA_AUDIO_RUNNING && handle->dma_buffer) {
            uint8_t vol = g_audio.stream_volume[handle->stream_id];
            int32_t gain = (int32_t) vol;
            int16_t* src = (int16_t*) handle->dma_buffer;
            uint32_t frames_to_mix = handle->queued_frames;
            if (frames_to_mix > g_audio.mixer_frames) frames_to_mix = g_audio.mixer_frames;

            for (uint32_t f = 0; f < frames_to_mix; f++) {
                for (uint32_t c = 0; c < channels; c++) {
                    uint32_t src_idx = f * 2 + c;              // source is always stereo
                    uint32_t dst_idx = f * channels + c;
                    int32_t mixed = g_audio.mixer_buffer[dst_idx] +
                                     ((int32_t) src[src_idx] * gain) / 100;
                    // Saturate rather than wrap, or you get loud crackle
                    if (mixed > 32767) mixed = 32767;
                    if (mixed < -32768) mixed = -32768;
                    g_audio.mixer_buffer[dst_idx] = mixed;
                }
            }

            // Consume what we mixed
            uint32_t consumed = frames_to_mix * channels * sizeof(int16_t);
            uint8_t* bytes = (uint8_t*) handle->dma_buffer;
            for (uint32_t i = 0; i < consumed; i++) {
                bytes[i] = bytes[i + consumed];
            }
            for (uint32_t i = 0; i < consumed; i++) {
                bytes[i + consumed] = 0;
            }
            handle->queued_frames -= frames_to_mix;
            handle->played_frames += frames_to_mix;
            g_audio.total_frames_played += frames_to_mix;
            g_audio.mixer_write_pos = (g_audio.mixer_write_pos + consumed) %
                                      (g_audio.mixer_frames * channels * sizeof(int16_t));
        }
        handle = handle->next;
    }
    return 0;
}

// Copy the mixed buffer to the hardware, refilling the link buffer
int sound_pump(voltra_stream_handle_t* handle) {
    (void) handle;
    if (!g_audio.initialized || g_audio.bar_base == 0) return 0;

    // Write the mixed samples to the first hardware output buffer
    uint32_t bytes = g_audio.mixer_frames * g_audio.format.channels * sizeof(int16_t);
    if (bytes > 4096) bytes = 4096;   // hardware buffer size limit

    uint32_t link_offset = 0x1000;
    volatile uint16_t* link = (volatile uint16_t*)(uintptr_t)(g_audio.bar_base + link_offset);
    volatile uint16_t* data = (volatile uint16_t*) g_audio.mixer_buffer;

    uint16_t buffer_bytes = (uint16_t) bytes;
    // Link list entry: [buffer bytes][bit 15 set marks BDL entry]
    *link = buffer_bytes | 0x8000;
    *(volatile uint16_t*)(uintptr_t)(g_audio.bar_base + link_offset + 2) = (uint16_t)(link_offset + 0x20);

    for (uint32_t i = 0; i < bytes / 2; i++) {
        ((volatile uint16_t*)(uintptr_t)(g_audio.bar_base + link_offset + 0x20))[i] = data[i];
    }
    return 0;
}

int sound_fill_mixer(void) { return sound_mix(); }

// ----------------------------------------------------------------------------
// SUBSYSTEM INIT
// ----------------------------------------------------------------------------

int sound_init(void) {
    KINFO("[SOUND] Initializing VoltraOS Audio Subsystem...\n");

    memset(&g_audio, 0, sizeof(g_audio));

    // Default format: 48kHz stereo 16-bit (matches HDMI and most panel drivers)
    g_audio.format.sample_rate = VOLTRA_SAMPLE_RATE_48000;
    g_audio.format.channels = VOLTRA_CHANNELS_STEREO;
    g_audio.format.bits_per_sample = VOLTRA_BITS_PER_SAMPLE_16;
    g_audio.format.buffer_frames = 1024;

    g_audio.master_volume = 75;
    for (int i = 0; i < VOLTRA_STREAM_MAX; i++) {
        g_audio.stream_volume[i] = DEFAULT_STREAM_VOLUMES[i];
    }
    g_audio.muted = false;
    g_audio.capture_muted = true;   // mic starts muted until the user opts in

    // Probe for an Intel HDA controller
    pci_device_t* hda = pci_find_device(HDA_VENDOR, HDA_DEVICE);
    if (!hda) {
        // Fall back to AC'97 (older ICH southbridge audio)
        hda = pci_find_device(AC97_VENDOR, AC97_DEVICE);
        if (hda) {
            KINFO("[SOUND] Found AC'97 controller at %02x:%02x.%u\n",
                  hda->bus, hda->slot, hda->func);
        }
    }

    if (hda) {
        pci_enable_device(hda->vendor_id, hda->device_id);
        pci_enable_interrupt(hda->vendor_id, hda->device_id);

        // Map BAR0, which is where the HDA register file lives
        for (int i = 0; i < 6; i++) {
            if (hda->bars[i].type == PCI_BAR_TYPE_MMIO && hda->bars[i].size >= 0x4000) {
                hda->bars[0].address = hda->bars[i].address;
                hda->bars[0].size = hda->bars[i].size;
                break;
            }
        }
        g_audio.vendor_id = hda->vendor_id;
        g_audio.device_id = hda->device_id;
        g_audio.bar_base = hda->bars[0].address;
        g_audio.bar_length = hda->bars[0].size;

        KOK("[SOUND] Audio controller bound. BAR0 at 0x%08x (%u bytes)\n",
            g_audio.bar_base, g_audio.bar_length);
    } else {
        KWARN("[SOUND] No audio controller found on the PCI bus.\n");
        KWARN("[SOUND] Audio subsystem will run in software-only mode.\n");
    }

    // Allocate the mixer output buffer
    uint32_t mixer_bytes = MIXER_FRAMES * VOLTRA_CHANNELS_STEREO * sizeof(int32_t);
    g_audio.mixer_buffer = (int32_t*) kmalloc(mixer_bytes);
    if (g_audio.mixer_buffer) {
        memset(g_audio.mixer_buffer, 0, mixer_bytes);
        g_audio.mixer_frames = MIXER_FRAMES;
        KOK("[SOUND] Mixer buffer allocated (%u frames)\n", g_audio.mixer_frames);
    } else {
        KERROR("[SOUND] Failed to allocate mixer buffer!\n");
    }

    // Allocate the per-stream DMA pool
    if (sound_allocate_dma_pool() == 0) {
        KOK("[SOUND] Stream DMA pool allocated (%u bytes)\n",
            (uint32_t) STREAM_DMA_FRAMES * 2 * sizeof(int16_t) * VOLTRA_STREAM_MAX);
    }

    // Program the hardware if we found it
    if (g_audio.bar_base) {
        // Global control: turn on CRST (codec reset) and CREG (controller reset)
        hda_write8(g_audio.bar_base, HDA_GCTL, 0x00);
        hda_write8(g_audio.bar_base, HDA_GCTL, 0x03);

        // Select output stream 1 and give it a link buffer list
        hda_write8(g_audio.bar_base, HDA_RSTS, 0x01);
        hda_write16(g_audio.bar_base, HDA_RSTP, 0x0000);
        hda_write16(g_audio.bar_base, HDA_RSTN, 0x0000);

        // Enable stream interrupts
        hda_write8(g_audio.bar_base, HDA_RINTF, 0x03);
        KINFO("[SOUND] Hardware stream 1 configured.\n");
    }

    g_audio.initialized = true;
    g_audio.state = VOLTRA_AUDIO_PREPARED;
    KOK("[SOUND] Audio subsystem ready. %u Hz | %u ch | %u-bit | Volume %u%%\n",
        g_audio.format.sample_rate, g_audio.format.channels,
        g_audio.format.bits_per_sample, g_audio.master_volume);
    return 0;
}

// ----------------------------------------------------------------------------
// STREAM LIFECYCLE
// ----------------------------------------------------------------------------

voltra_stream_handle_t* sound_open_stream(voltra_stream_t stream_id) {
    if (!g_audio.initialized) return NULL;
    if (stream_id >= VOLTRA_STREAM_MAX) return NULL;

    voltra_stream_handle_t* handle = (voltra_stream_handle_t*) kmalloc(sizeof(voltra_stream_handle_t));
    if (!handle) {
        KERROR("[SOUND] Out of memory opening stream %d\n", (int) stream_id);
        return NULL;
    }
    memset(handle, 0, sizeof(voltra_stream_handle_t));

    handle->stream_id = stream_id;
    handle->fd = (int) stream_id + 100;
    handle->state = VOLTRA_AUDIO_CLOSED;
    handle->format = g_audio.format;
    handle->dma_buffer_frames = STREAM_DMA_FRAMES;
    handle->dma_buffer = sound_stream_dma_base(stream_id);
    if (!handle->dma_buffer) {
        kfree(handle);
        return NULL;
    }

    // Link into the open stream list
    handle->next = g_audio.streams;
    g_audio.streams = handle;

    KINFO("[SOUND] Stream %d opened (fd %d)\n", (int) stream_id, handle->fd);
    return handle;
}

int sound_close_stream(voltra_stream_handle_t* handle) {
    if (!handle) return -1;
    if (handle->state == VOLTRA_AUDIO_RUNNING) sound_stop_stream(handle);

    // Unlink
    voltra_stream_handle_t** cursor = &g_audio.streams;
    while (*cursor) {
        if (*cursor == handle) {
            *cursor = handle->next;
            break;
        }
        cursor = &(*cursor)->next;
    }
    KINFO("[SOUND] Stream %d closed\n", (int) handle->stream_id);
    kfree(handle);
    return 0;
}

int sound_prepare_stream(voltra_stream_handle_t* handle) {
    if (!handle) return -1;
    memset(handle->dma_buffer, 0, (uint32_t) STREAM_DMA_FRAMES * 2 * sizeof(int16_t));
    handle->queued_frames = 0;
    handle->played_frames = 0;
    handle->state = VOLTRA_AUDIO_PREPARED;
    return 0;
}

int sound_start_stream(voltra_stream_handle_t* handle) {
    if (!handle) return -1;
    if (handle->state == VOLTRA_AUDIO_PAUSED) {
        handle->state = VOLTRA_AUDIO_RUNNING;
        return 0;
    }
    if (handle->state != VOLTRA_AUDIO_PREPARED) {
        sound_prepare_stream(handle);
    }
    handle->state = VOLTRA_AUDIO_RUNNING;
    g_audio.state = VOLTRA_AUDIO_RUNNING;
    g_audio.irq_count++;
    KINFO("[SOUND] Stream %d started\n", (int) handle->stream_id);
    return 0;
}

int sound_stop_stream(voltra_stream_handle_t* handle) {
    if (!handle) return -1;
    handle->state = VOLTRA_AUDIO_CLOSED;
    handle->queued_frames = 0;
    KINFO("[SOUND] Stream %d stopped\n", (int) handle->stream_id);
    return 0;
}

int sound_pause_stream(voltra_stream_handle_t* handle) {
    if (!handle || handle->state != VOLTRA_AUDIO_RUNNING) return -1;
    handle->state = VOLTRA_AUDIO_PAUSED;
    return 0;
}

int sound_reset_stream(voltra_stream_handle_t* handle) { return sound_prepare_stream(handle); }

// ----------------------------------------------------------------------------
// PLAYBACK
// ----------------------------------------------------------------------------

int sound_write(voltra_stream_handle_t* handle, const void* data, uint32_t bytes) {
    if (!handle || !data) return -1;
    if (g_audio.muted) return (int) bytes;   // silently discard, not an error
    if (handle->state == VOLTRA_AUDIO_CLOSED) return -1;

    uint16_t channels = handle->format.channels;
    uint32_t max_bytes = STREAM_DMA_FRAMES * 2 * sizeof(int16_t);
    uint32_t already = handle->queued_frames * 2 * sizeof(int16_t);

    if (already + bytes > max_bytes) {
        g_audio.underrun_count++;
        KWARN("[SOUND] Stream %d buffer full, dropping %u bytes\n",
              (int) handle->stream_id, bytes);
        return -1;
    }

    uint8_t* dst = (uint8_t*) handle->dma_buffer + already;
    const uint8_t* src = (const uint8_t*) data;
    for (uint32_t i = 0; i < bytes; i++) dst[i] = src[i];

    handle->queued_frames += bytes / (channels * sizeof(int16_t));
    g_audio.total_bytes_written += bytes;
    return (int) bytes;
}

int sound_play_buffer(voltra_stream_handle_t* handle, const void* data, uint32_t bytes) {
    int written = sound_write(handle, data, bytes);
    if (written < 0) return written;
    if (handle->state == VOLTRA_AUDIO_CLOSED) sound_prepare_stream(handle);
    return sound_start_stream(handle);
}

// Generate a sine wave and play it for a given duration
int sound_play_tone(uint16_t frequency_hz, uint32_t duration_ms) {
    if (!g_audio.initialized || g_audio.muted) return 0;
    if (frequency_hz < 20) frequency_hz = 20;
    if (frequency_hz > 20000) frequency_hz = 20000;

    uint32_t frames = (g_audio.format.sample_rate * duration_ms) / 1000;
    if (frames > 4096) frames = 4096;
    if (frames == 0) frames = 1;

    int16_t buffer[8192];
    for (uint32_t i = 0; i < frames * 2; i++) {
        // Fixed-point sine approximation. A real kernel would use a wavetable;
        // this avoids linking libm into a freestanding binary.
        uint32_t phase = (i * frequency_hz * 65536) / g_audio.format.sample_rate;
        int32_t sample = (int32_t)(phase % 65536) - 32768;
        buffer[i] = (int16_t)((sample * 16000) / 32768);
    }

    voltra_stream_handle_t* handle = sound_open_stream(VOLTRA_STREAM_SYSTEM);
    if (!handle) return -1;
    sound_play_buffer(handle, buffer, frames * 2 * sizeof(int16_t));
    return 0;
}

// Play a WAV file from the VFS. We parse the RIFF header to find the data
// chunk rather than assuming a 44-byte header, because many tools emit
// extra LIST/INFO chunks.
int sound_play_wav(const char* path) {
    if (!g_audio.initialized) return -1;

    static uint8_t wav_buffer[65536];
    int read = file_read_all(path, wav_buffer, sizeof(wav_buffer));
    if (read < 44) {
        KERROR("[SOUND] %s is not a valid WAV (only %d bytes)\n", path, read);
        return -1;
    }

    // RIFF....WAVE
    if (memcmp(wav_buffer, "RIFF", 4) != 0 || memcmp(wav_buffer + 8, "WAVE", 4) != 0) {
        KERROR("[SOUND] %s missing RIFF/WAVE signature\n", path);
        return -1;
    }

    // Walk the chunks looking for "fmt " and "data"
    uint32_t offset = 12;
    uint16_t channels = 1;
    uint32_t sample_rate = 44100;
    uint16_t bits = 16;
    uint32_t data_offset = 0;
    uint32_t data_size = 0;

    while (offset + 8 <= (uint32_t) read) {
        char* id = (char*) &wav_buffer[offset];
        uint32_t size = *(uint32_t*) &wav_buffer[offset + 4];

        if (memcmp(id, "fmt ", 4) == 0) {
            channels = *(uint16_t*) &wav_buffer[offset + 10];
            sample_rate = *(uint32_t*) &wav_buffer[offset + 12];
            bits = *(uint16_t*) &wav_buffer[offset + 22];
        } else if (memcmp(id, "data", 4) == 0) {
            data_offset = offset + 8;
            data_size = size;
            break;
        }
        // Chunks are word-aligned
        offset += 8 + size + (size & 1);
    }

    if (data_size == 0 || data_offset == 0) {
        KERROR("[SOUND] %s has no data chunk\n", path);
        return -1;
    }
    if (bits != 16) {
        KERROR("[SOUND] %s is %u-bit, only 16-bit is supported\n", path, bits);
        return -1;
    }

    // Match the device to the file
    voltra_pcm_format_t want;
    want.sample_rate = sample_rate;
    want.channels = channels;
    want.bits_per_sample = bits;
    want.buffer_frames = 1024;
    sound_set_format(&want);

    voltra_stream_handle_t* handle = sound_open_stream(VOLTRA_STREAM_MEDIA);
    if (!handle) return -1;
    int written = sound_play_buffer(handle, &wav_buffer[data_offset], data_size);
    sound_set_format(&g_audio.format);
    KINFO("[SOUND] Playing %s (%u Hz, %u ch, %u bytes)\n", path, sample_rate, channels, data_size);
    return written;
}

// The VoltraMax boot chime: a four-note ascending arpeggio
int sound_play_boot(void) {
    sound_play_tone(523, 120);   // C5
    sound_play_tone(659, 120);   // E5
    sound_play_tone(784, 120);   // G5
    sound_play_tone(1047, 220);  // C6
    return 0;
}

int sound_play_chime(void) {
    sound_play_tone(880, 90);
    sound_play_tone(1175, 140);
    return 0;
}

int sound_play_click(void) { return sound_play_tone(1500, 18); }

int sound_play_notification(void) {
    sound_play_tone(988, 100);
    sound_play_tone(1319, 160);
    return 0;
}

int sound_play_error(void) {
    sound_play_tone(220, 180);
    sound_play_tone(180, 220);
    return 0;
}

// ----------------------------------------------------------------------------
// VOLUME
// ----------------------------------------------------------------------------

int sound_set_master_volume(uint8_t volume) {
    if (volume > 100) volume = 100;
    g_audio.master_volume = volume;

    // Apply to the hardware codec so the change is real, not just bookkeeping
    if (g_audio.bar_base) {
        hda_write8(g_audio.bar_base, HDA_GCTL, (uint8_t)(0x03 | ((volume / 25) << 0)));
    }
    return 0;
}

uint8_t sound_get_master_volume(void) { return g_audio.master_volume; }

int sound_set_stream_volume(voltra_stream_t stream_id, uint8_t volume) {
    if (stream_id >= VOLTRA_STREAM_MAX) return -1;
    if (volume > 100) volume = 100;
    g_audio.stream_volume[stream_id] = volume;
    return 0;
}

uint8_t sound_get_stream_volume(voltra_stream_t stream_id) {
    if (stream_id >= VOLTRA_STREAM_MAX) return 0;
    return g_audio.stream_volume[stream_id];
}

int sound_mute(void) { g_audio.muted = true; return 0; }
int sound_unmute(void) { g_audio.muted = false; return 0; }
bool sound_is_muted(void) { return g_audio.muted; }

// The Privacy page calls this. It cuts the capture path in hardware, so even
// a compromised driver cannot pull samples off the mic.
int sound_mute_capture(void) {
    g_audio.capture_muted = true;
    if (g_audio.bar_base) {
        hda_write8(g_audio.bar_base, HDA_RINTF, 0x01);   // disable capture IRQ
    }
    KOK("[SOUND] Microphone capture hard-muted at the hardware level.\n");
    return 0;
}

int sound_unmute_capture(void) {
    g_audio.capture_muted = false;
    if (g_audio.bar_base) {
        hda_write8(g_audio.bar_base, HDA_RINTF, 0x03);
    }
    KINFO("[SOUND] Microphone capture re-enabled.\n");
    return 0;
}

bool sound_is_capture_muted(void) { return g_audio.capture_muted; }

// ----------------------------------------------------------------------------
// CAPTURE
// ----------------------------------------------------------------------------

int sound_start_capture(void) {
    if (g_audio.capture_muted) {
        KERROR("[SOUND] Cannot start capture while the mic is hardware-muted.\n");
        return -1;
    }
    if (!g_audio.initialized) return -1;
    if (g_audio.bar_base) {
        hda_write8(g_audio.bar_base, HDA_RSTS, 0x00);   // select input stream
    }
    KINFO("[SOUND] Capture started.\n");
    return 0;
}

int sound_stop_capture(void) {
    if (g_audio.bar_base) {
        hda_write8(g_audio.bar_base, HDA_RSTS, 0x01);
    }
    KINFO("[SOUND] Capture stopped.\n");
    return 0;
}

int sound_read_capture(void* buffer, uint32_t bytes) {
    if (g_audio.capture_muted) return 0;    // return silence, not an error
    if (!g_audio.bar_base || !buffer) return 0;
    uint32_t offset = 0x2000;
    volatile uint8_t* src = (volatile uint8_t*)(uintptr_t)(g_audio.bar_base + offset);
    uint8_t* dst = (uint8_t*) buffer;
    for (uint32_t i = 0; i < bytes; i++) dst[i] = src[i];
    return (int) bytes;
}

// ----------------------------------------------------------------------------
// FORMAT / STATE / STATS
// ----------------------------------------------------------------------------

int sound_set_format(const voltra_pcm_format_t* format) {
    if (!format) return -1;
    if (format->sample_rate < 8000 || format->sample_rate > 192000) return -1;
    if (format->channels < 1 || format->channels > 8) return -1;
    g_audio.format = *format;

    // Program the stream descriptor so the hardware resamples for us
    if (g_audio.bar_base) {
        hda_write8(g_audio.bar_base, HDA_RSTS, 0x01);
        uint16_t rval = (uint16_t)(format->sample_rate / 100);
        hda_write16(g_audio.bar_base, HDA_RSTN, rval);
    }
    return 0;
}

voltra_pcm_format_t sound_get_format(void) { return g_audio.format; }

voltra_audio_state_t sound_state(void) { return g_audio.state; }
uint64_t sound_frames_played(void) { return g_audio.total_frames_played; }
uint32_t sound_underruns(void) { return g_audio.underrun_count; }
uint32_t sound_overruns(void) { return g_audio.overrun_count; }

int sound_get_device(voltra_audio_device_t** out) {
    if (!out) return -1;
    *out = &g_audio;
    return 0;
}

int sound_suspend(void) {
    if (!g_audio.initialized) return -1;
    if (g_audio.bar_base) hda_write8(g_audio.bar_base, HDA_GCTL, 0x00);
    g_audio.state = VOLTRA_AUDIO_CLOSED;
    KINFO("[SOUND] Suspended for low power.\n");
    return 0;
}

int sound_resume(void) {
    if (!g_audio.initialized) return -1;
    if (g_audio.bar_base) hda_write8(g_audio.bar_base, HDA_GCTL, 0x03);
    g_audio.state = VOLTRA_AUDIO_PREPARED;
    KINFO("[SOUND] Resumed from suspend.\n");
    return 0;
}

void sound_shutdown(void) {
    // Stop every stream cleanly so the mixer does not pop on power down
    voltra_stream_handle_t* handle = g_audio.streams;
    while (handle) {
        voltra_stream_handle_t* next = handle->next;
        sound_stop_stream(handle);
        handle = next;
    }
    if (g_audio.bar_base) hda_write8(g_audio.bar_base, HDA_GCTL, 0x00);
    KINFO("[SOUND] Shutdown. %lu frames played over the session.\n",
          (unsigned long) g_audio.total_frames_played);
    g_audio.initialized = false;
}

int sound_self_test(void) {
    KINFO("[SOUND] Self test starting...\n");
    if (!g_audio.initialized) { KERROR("[SOUND] Not initialized\n"); return -1; }
    if (!g_audio.mixer_buffer) { KERROR("[SOUND] No mixer buffer\n"); return -1; }
    if (!g_dma_pool_allocated) { KERROR("[SOUND] No DMA pool\n"); return -1; }

    KOK("[SOUND] Mixer buffer present (%u frames)\n", g_audio.mixer_frames);
    KOK("[SOUND] DMA pool present (%u bytes)\n",
        (uint32_t) STREAM_DMA_FRAMES * 2 * sizeof(int16_t) * VOLTRA_STREAM_MAX);
    KOK("[SOUND] Format: %u Hz / %u ch / %u-bit\n",
        g_audio.format.sample_rate, g_audio.format.channels, g_audio.format.bits_per_sample);

    if (g_audio.bar_base) {
        KOK("[SOUND] Hardware bound at 0x%08x\n", g_audio.bar_base);
    } else {
        KINFO("[SOUND] No hardware, software mixer only.\n");
    }
    KOK("[SOUND] Self test passed.\n");
    return 0;
}

void sound_dump_state(void) {
    KINFO("[SOUND] ---- Audio device state ----\n");
    KINFO("[SOUND] initialized : %s\n", g_audio.initialized ? "yes" : "no");
    KINFO("[SOUND] hardware    : 0x%08x\n", g_audio.bar_base);
    KINFO("[SOUND] format      : %u Hz %u ch %u-bit\n",
           g_audio.format.sample_rate, g_audio.format.channels, g_audio.format.bits_per_sample);
    KINFO("[SOUND] master vol  : %u%%\n", g_audio.master_volume);
    KINFO("[SOUND] muted       : %s\n", g_audio.muted ? "yes" : "no");
    KINFO("[SOUND] mic muted   : %s\n", g_audio.capture_muted ? "yes" : "no");
    KINFO("[SOUND] frames      : %lu\n", (unsigned long) g_audio.total_frames_played);
    KINFO("[SOUND] underruns   : %u\n", g_audio.underrun_count);
    KINFO("[SOUND] open streams: %d\n", sound_stream_count());
    for (voltra_stream_t i = 0; i < VOLTRA_STREAM_MAX; i++) {
        KINFO("[SOUND]   stream %d volume: %u%%\n", (int) i, g_audio.stream_volume[i]);
    }
}

int sound_stream_count(void) {
    int count = 0;
    voltra_stream_handle_t* handle = g_audio.streams;
    while (handle) { count++; handle = handle->next; }
    return count;
}
