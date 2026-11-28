package com.streamflow.tv

import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout
import java.util.Locale

class PlayerActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "SFPlayer"
    }

    private lateinit var videoLayout: VLCVideoLayout
    private lateinit var bufferingView: ProgressBar
    private lateinit var messageView: TextView
    private lateinit var osdView: LinearLayout
    private lateinit var titleView: TextView
    private lateinit var indexView: TextView
    private lateinit var progressBar: ProgressBar
    private lateinit var timeView: TextView

    private lateinit var libVlc: LibVLC
    private lateinit var player: MediaPlayer
    private val handler = Handler(Looper.getMainLooper())

    private var index = 0
    private var caching = 3000
    private var startedOnce = false
    private var centerLong = false
    private var lastPositionMs = 0L
    private var lastDurationMs = 0L
    private var rebufferCount = 0
    private var inBufferingStall = false
    private val prefetchingIndices = mutableSetOf<Int>()

    private val hideOsdRunnable = Runnable {
        osdView.visibility = View.GONE
        handler.removeCallbacks(osdTickRunnable)
    }

    private val osdTickRunnable = object : Runnable {
        override fun run() {
            if (osdView.visibility == View.VISIBLE) {
                updateOsdProgress()
                handler.postDelayed(this, 1000)
            }
        }
    }

    private val progressTickRunnable = object : Runnable {
        override fun run() {
            if (!isFinishing && !isDestroyed) {
                emitProgress("progress")
                handler.postDelayed(this, 10000)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_player)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        if (PlayerSession.items.isEmpty()) {
            finish()
            return
        }

        videoLayout = findViewById(R.id.video_layout)
        bufferingView = findViewById(R.id.buffering)
        messageView = findViewById(R.id.message)
        osdView = findViewById(R.id.osd)
        titleView = findViewById(R.id.title)
        indexView = findViewById(R.id.index)
        progressBar = findViewById(R.id.progress)
        timeView = findViewById(R.id.time)

        caching = PlayerSession.networkCachingMs.coerceIn(500, 20000)
        libVlc = LibVLC(
            this,
            arrayListOf(
                "--network-caching=$caching",
                "--http-reconnect",
                "--audio-time-stretch",
                "--audio-language=fr,fre,fra"
            )
        )
        player = MediaPlayer(libVlc)
        player.setEventListener { onPlayerEvent(it) }

        index = PlayerSession.startIndex.coerceIn(0, PlayerSession.items.size - 1)
    }

    override fun onStart() {
        super.onStart()
        player.attachViews(videoLayout, null, true, false)
        if (!startedOnce) {
            startedOnce = true
            playCurrent()
        } else {
            player.play()
        }
    }

    override fun onStop() {
        emitProgress("progress")
        handler.removeCallbacks(progressTickRunnable)
        handler.removeCallbacks(osdTickRunnable)
        player.pause()
        player.detachViews()
        super.onStop()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        player.stop()
        player.release()
        libVlc.release()
        super.onDestroy()
    }

    private fun playCurrent() {
        val items = PlayerSession.items
        if (index !in items.indices) {
            finish()
            return
        }
        val item = items[index]
        titleView.text = item.title
        indexView.text = "Fichier ${index + 1}/${items.size}"
        bufferingView.visibility = View.VISIBLE
        messageView.visibility = View.GONE
        inBufferingStall = false
        lastPositionMs = item.startPositionMs
        lastDurationMs = 0L
        showOsd(autoHide = true)

        if (item.url == null) {
            val link = item.link
            if (link == null) {
                showError("Lien indisponible")
                return
            }
            messageView.text = "Préparation du lien…"
            messageView.visibility = View.VISIBLE
            val requestedIndex = index
            AlldebridUnlocker.unlock(PlayerSession.apiKey, link) { url, err ->
                if (isFinishing || isDestroyed || requestedIndex != index) return@unlock
                if (url != null) {
                    item.url = url
                    messageView.visibility = View.GONE
                    startMedia(item)
                } else {
                    val reason = err ?: "Erreur inconnue"
                    showError("Débridage impossible : $reason")
                    PlayerEventBus.emit("error", index, lastPositionMs, lastDurationMs, reason)
                }
            }
            return
        }

        startMedia(item)
    }

    private fun startMedia(item: PlayerSession.Item) {
        val media = Media(libVlc, Uri.parse(item.url))
        media.setHWDecoderEnabled(true, false)
        media.addOption(":network-caching=$caching")
        if (item.startPositionMs > 5000) {
            media.addOption(":start-time=${item.startPositionMs / 1000}")
        }
        lastPositionMs = item.startPositionMs
        lastDurationMs = 0L
        player.setMedia(media)
        media.release()
        player.play()
    }

    private fun onPlayerEvent(e: MediaPlayer.Event) {
        handler.post {
            if (isFinishing || isDestroyed) return@post
            when (e.type) {
                MediaPlayer.Event.Playing -> {
                    bufferingView.visibility = View.GONE
                    messageView.visibility = View.GONE
                    inBufferingStall = false
                    prefetchNext()
                    handler.removeCallbacks(progressTickRunnable)
                    handler.postDelayed(progressTickRunnable, 10000)
                    Log.i(TAG, "item ${index + 1}/${PlayerSession.items.size} playing")
                }

                MediaPlayer.Event.Buffering -> {
                    if (e.buffering < 100f) {
                        bufferingView.visibility = View.VISIBLE
                        if (!inBufferingStall) {
                            inBufferingStall = true
                            rebufferCount++
                            Log.i(TAG, "rebuffer #$rebufferCount")
                        }
                    } else {
                        inBufferingStall = false
                        bufferingView.visibility = View.GONE
                    }
                }

                MediaPlayer.Event.TimeChanged -> {
                    lastPositionMs = e.timeChanged
                }

                MediaPlayer.Event.LengthChanged -> {
                    lastDurationMs = e.lengthChanged
                }

                MediaPlayer.Event.EndReached -> {
                    handler.removeCallbacks(progressTickRunnable)
                    val dur = player.length.let { if (it > 0) it else lastDurationMs }
                    if (dur > 0) {
                        PlayerEventBus.emit("ended", index, dur, dur)
                    }
                    if (index + 1 < PlayerSession.items.size) {
                        index++
                        playCurrent()
                    } else {
                        finish()
                    }
                }

                MediaPlayer.Event.EncounteredError -> {
                    Log.w(TAG, "item ${index + 1}/${PlayerSession.items.size} encountered playback error")
                    PlayerEventBus.emit("error", index, lastPositionMs, lastDurationMs, "playback error")
                    showError("Lecture impossible. ↓ fichier suivant · Retour pour quitter")
                }
            }
        }
    }

    private fun prefetchNext() {
        val nextIndex = index + 1
        val items = PlayerSession.items
        if (nextIndex >= items.size) return
        val nextItem = items[nextIndex]
        val link = nextItem.link ?: return
        if (nextItem.url != null || !prefetchingIndices.add(nextIndex)) return

        AlldebridUnlocker.unlock(PlayerSession.apiKey, link) { url, _ ->
            prefetchingIndices.remove(nextIndex)
            if (!isFinishing && !isDestroyed && url != null) {
                nextItem.url = url
            }
        }
    }

    private fun emitProgress(type: String) {
        val pos = player.time.let { if (it > 0) it else lastPositionMs }
        val dur = player.length.let { if (it > 0) it else lastDurationMs }
        if (dur > 0) {
            PlayerEventBus.emit(type, index, pos, dur)
        }
    }

    private fun showError(msg: String) {
        bufferingView.visibility = View.GONE
        messageView.text = msg
        messageView.visibility = View.VISIBLE
    }

    private fun showOsd(autoHide: Boolean = true) {
        osdView.visibility = View.VISIBLE
        updateOsdProgress()
        handler.removeCallbacks(osdTickRunnable)
        handler.postDelayed(osdTickRunnable, 1000)
        handler.removeCallbacks(hideOsdRunnable)
        if (autoHide) {
            handler.postDelayed(hideOsdRunnable, 5000)
        }
    }

    private fun updateOsdProgress() {
        val pos = player.time.let { if (it >= 0) it else lastPositionMs }
        val dur = player.length.let { if (it > 0) it else lastDurationMs }
        progressBar.progress = if (dur > 0) ((pos * 1000L) / dur).toInt().coerceIn(0, 1000) else 0
        timeView.text = "${formatTime(pos)} / ${formatTime(dur)}"
    }

    private fun formatTime(ms: Long): String {
        val totalSec = (ms / 1000L).coerceAtLeast(0L)
        val hours = totalSec / 3600L
        val minutes = (totalSec % 3600L) / 60L
        val seconds = totalSec % 60L
        return String.format(Locale.US, "%d:%02d:%02d", hours, minutes, seconds)
    }

    private fun seekBy(deltaMs: Long) {
        if (!player.isSeekable) return
        val dur = player.length.let { if (it > 0) it else lastDurationMs }
        if (dur <= 1000L) return
        val current = player.time.let { if (it >= 0) it else lastPositionMs }
        val target = (current + deltaMs).coerceIn(0L, dur - 1000L)
        player.setTime(target)
        lastPositionMs = target
        showOsd(autoHide = true)
    }

    private fun togglePause() {
        if (player.isPlaying) {
            player.pause()
            emitProgress("progress")
            showOsd(autoHide = false)
        } else {
            player.play()
            showOsd(autoHide = true)
        }
    }

    private fun next() {
        if (index + 1 < PlayerSession.items.size) {
            emitProgress("progress")
            handler.removeCallbacks(progressTickRunnable)
            player.stop()
            index++
            playCurrent()
        }
    }

    private fun previous() {
        if (index > 0) {
            emitProgress("progress")
            handler.removeCallbacks(progressTickRunnable)
            player.stop()
            index--
            playCurrent()
        } else {
            player.setTime(0L)
            lastPositionMs = 0L
            showOsd(autoHide = true)
        }
    }

    private fun showTracksDialog() {
        AlertDialog.Builder(this)
            .setTitle("Pistes")
            .setItems(arrayOf("Piste audio", "Sous-titres")) { _, which ->
                if (which == 0) {
                    showTrackPicker("Piste audio", player.audioTracks, player.audioTrack) { id ->
                        player.setAudioTrack(id)
                    }
                } else {
                    showTrackPicker("Sous-titres", player.spuTracks, player.spuTrack) { id ->
                        player.setSpuTrack(id)
                    }
                }
            }
            .show()
    }

    private fun showTrackPicker(
        dialogTitle: String,
        tracks: Array<MediaPlayer.TrackDescription>?,
        currentId: Int,
        onSelect: (Int) -> Unit
    ) {
        if (tracks.isNullOrEmpty()) {
            Toast.makeText(this, "Aucune piste disponible", Toast.LENGTH_SHORT).show()
            return
        }
        val names = tracks.map { it.name ?: "Piste ${it.id}" }.toTypedArray()
        val checkedIndex = tracks.indexOfFirst { it.id == currentId }
        AlertDialog.Builder(this)
            .setTitle(dialogTitle)
            .setSingleChoiceItems(names, checkedIndex) { dialog, which ->
                onSelect(tracks[which].id)
                dialog.dismiss()
            }
            .show()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER,
            KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                event.startTracking()
                if (event.repeatCount == 0) {
                    centerLong = false
                }
                return true
            }

            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                togglePause()
                return true
            }

            KeyEvent.KEYCODE_DPAD_LEFT,
            KeyEvent.KEYCODE_MEDIA_REWIND -> {
                seekBy(-10_000L)
                return true
            }

            KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                seekBy(10_000L)
                return true
            }

            KeyEvent.KEYCODE_DPAD_UP -> {
                if (osdView.visibility == View.VISIBLE) previous() else showOsd(autoHide = true)
                return true
            }

            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (osdView.visibility == View.VISIBLE) next() else showOsd(autoHide = true)
                return true
            }

            KeyEvent.KEYCODE_MEDIA_NEXT -> {
                next()
                return true
            }

            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                previous()
                return true
            }

            KeyEvent.KEYCODE_MENU,
            KeyEvent.KEYCODE_INFO -> {
                showTracksDialog()
                return true
            }

            KeyEvent.KEYCODE_BACK -> {
                emitProgress("closed")
                finish()
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyLongPress(keyCode: Int, event: KeyEvent): Boolean {
        if (
            keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
            keyCode == KeyEvent.KEYCODE_ENTER ||
            keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
        ) {
            centerLong = true
            showTracksDialog()
            return true
        }
        return super.onKeyLongPress(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (
            keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
            keyCode == KeyEvent.KEYCODE_ENTER ||
            keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
        ) {
            if (!centerLong) {
                togglePause()
            }
            return true
        }
        return super.onKeyUp(keyCode, event)
    }
}
