package com.bandforge.app.audio

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import com.bandforge.app.model.AudioState
import com.bandforge.app.model.MusicTrack
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * BDF dual-channel audio.
 *
 * Channel A ("Bluetooth Headphones / BDF Music") is an ExoPlayer pinned to the A2DP output with
 * [ExoPlayer.setPreferredAudioDevice]. Its volume is independent of the phone's media stream.
 *
 * Channel B ("Phone Speaker / System Audio") is the phone's STREAM_MUSIC volume, which is what
 * every other app uses. Android mixes both channels at the audio HAL, so the two sliders really
 * are independent; when no A2DP device is present the player falls back to the speaker and the
 * state reports `routedToBluetooth = false` instead of pretending.
 */
class DualAudioRouter(context: Context) {

    private val appContext = context.applicationContext
    private val audioManager =
        appContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private val player: ExoPlayer = ExoPlayer.Builder(appContext).build().apply {
        setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build(),
            true
        )
        addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                _state.update { it.copy(playing = isPlaying) }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) {
                    skip(1)
                }
            }
        })
    }

    private val _state = MutableStateFlow(AudioState())
    val state: StateFlow<AudioState> = _state.asStateFlow()

    private var playlist: List<MusicTrack> = emptyList()
    private var index = 0

    init {
        routeToBluetooth()
        _state.update { it.copy(speakerVolume = currentSpeakerFraction()) }
    }

    fun setPlaylist(tracks: List<MusicTrack>) {
        playlist = tracks
        if (tracks.isEmpty()) {
            player.clearMediaItems()
            _state.update {
                it.copy(
                    trackCount = 0,
                    trackIndex = 0,
                    title = "",
                    artist = "",
                    playing = false
                )
            }
            return
        }
        index = index.coerceIn(0, tracks.lastIndex)
        player.setMediaItems(tracks.map { MediaItem.fromUri(it.uri) }, index, 0L)
        player.prepare()
        _state.update {
            it.copy(
                trackCount = tracks.size,
                trackIndex = index,
                title = tracks[index].title,
                artist = tracks[index].artist
            )
        }
    }

    fun play(track: MusicTrack? = null) {
        if (track != null) {
            val existing = playlist.indexOfFirst { it.id == track.id }
            if (existing >= 0) {
                index = existing
            } else {
                playlist = playlist + track
                player.addMediaItem(MediaItem.fromUri(track.uri))
                index = playlist.lastIndex
            }
        }
        if (playlist.isEmpty()) return
        routeToBluetooth()
        player.seekTo(index, 0L)
        player.play()
        _state.update {
            it.copy(
                trackIndex = index,
                trackCount = playlist.size,
                title = playlist[index].title,
                artist = playlist[index].artist,
                playing = true
            )
        }
    }

    fun toggle() {
        if (player.isPlaying) {
            player.pause()
            _state.update { it.copy(playing = false) }
        } else if (player.mediaItemCount > 0) {
            player.play()
            _state.update { it.copy(playing = true) }
        }
    }

    fun skip(delta: Int) {
        if (playlist.isEmpty()) return
        index = ((index + delta) % playlist.size + playlist.size) % playlist.size
        player.seekTo(index, 0L)
        if (player.isPlaying) player.play()
        _state.update {
            it.copy(
                trackIndex = index,
                title = playlist[index].title,
                artist = playlist[index].artist
            )
        }
    }

    fun setHeadphoneVolume(value: Float) {
        val clamped = value.coerceIn(0f, 1f)
        player.volume = clamped
        _state.update { it.copy(headphoneVolume = clamped) }
    }

    fun setSpeakerVolume(value: Float) {
        val clamped = value.coerceIn(0f, 1f)
        val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val target = (clamped * max).toInt().coerceIn(0, max)
        runCatching {
            audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
        }.onFailure { Log.w(TAG, "Unable to set media stream volume", it) }
        _state.update { it.copy(speakerVolume = clamped) }
    }

    fun currentSpeakerFraction(): Float {
        val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val current = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
        return (current.toFloat() / max.toFloat()).coerceIn(0f, 1f)
    }

    fun refreshRoute() {
        routeToBluetooth()
    }

    fun release() {
        runCatching { player.release() }
    }

    @OptIn(UnstableApi::class)
    private fun routeToBluetooth() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        val device: AudioDeviceInfo? = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            .firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP }
        val applied = runCatching { player.setPreferredAudioDevice(device) }.isSuccess
        _state.update { it.copy(routedToBluetooth = applied && device != null) }
    }

    companion object {
        private const val TAG = "DualAudioRouter"
    }
}
