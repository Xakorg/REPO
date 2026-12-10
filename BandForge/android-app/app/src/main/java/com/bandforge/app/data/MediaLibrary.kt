package com.bandforge.app.data

import android.content.ContentUris
import android.content.Context
import android.os.Build
import android.provider.MediaStore
import android.util.Log
import com.bandforge.app.model.MusicTrack

/**
 * Reads the user's on-device music library through MediaStore. Playback happens in
 * [com.bandforge.app.audio.DualAudioRouter]; nothing is copied or uploaded.
 */
class MediaLibrary(private val context: Context) {

    fun loadTracks(limit: Int = 60): List<MusicTrack> {
        val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
        } else {
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        }
        val projection = arrayOf(
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.ALBUM,
            MediaStore.Audio.Media.DURATION
        )
        val selection = "${MediaStore.Audio.Media.IS_MUSIC} != 0"
        val tracks = ArrayList<MusicTrack>()
        try {
            context.contentResolver.query(
                collection,
                projection,
                selection,
                null,
                "${MediaStore.Audio.Media.TITLE} ASC"
            )?.use { cursor ->
                val idColumn = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                val titleColumn = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE)
                val artistColumn = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST)
                val albumColumn = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM)
                val durationColumn = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION)
                while (cursor.moveToNext() && tracks.size < limit) {
                    val id = cursor.getLong(idColumn)
                    tracks.add(
                        MusicTrack(
                            id = id.toString(),
                            title = cursor.getString(titleColumn) ?: "Unknown title",
                            artist = cursor.getString(artistColumn) ?: "Unknown artist",
                            album = cursor.getString(albumColumn) ?: "",
                            uri = ContentUris.withAppendedId(collection, id).toString(),
                            durationMs = cursor.getLong(durationColumn)
                        )
                    )
                }
            }
        } catch (error: SecurityException) {
            Log.w(TAG, "Media permission missing while loading playlist", error)
            return emptyList()
        } catch (error: Exception) {
            Log.w(TAG, "MediaStore query failed", error)
            return emptyList()
        }
        return tracks
    }

    companion object {
        private const val TAG = "MediaLibrary"
    }
}
