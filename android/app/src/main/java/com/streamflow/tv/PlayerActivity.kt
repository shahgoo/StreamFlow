package com.streamflow.tv

import android.annotation.SuppressLint
import android.app.UiModeManager
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout
import java.util.Locale

class PlayerActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "SFPlayer"
    }

    private lateinit var playerRoot: FrameLayout
    private lateinit var videoLayout: VLCVideoLayout
    private lateinit var bufferingView: ProgressBar
    private lateinit var messageView: TextView
    private lateinit var topTouchBar: LinearLayout
    private lateinit var osdView: LinearLayout
    private lateinit var titleView: TextView
    private lateinit var indexView: TextView
    private lateinit var progressBar: SeekBar
    private lateinit var timeView: TextView
    private lateinit var touchControls: LinearLayout
    private lateinit var tvHint: TextView
    private lateinit var btnClose: Button
    private lateinit var btnTracks: Button
    private lateinit var btnPrev: Button
    private lateinit var btnRew: Button
    private lateinit var btnPlayPause: Button
    private lateinit var btnFfwd: Button
    private lateinit var btnNext: Button

    private lateinit var libVlc: LibVLC
    private lateinit var player: MediaPlayer
    private val handler = Handler(Looper.getMainLooper())

    private var isTvDevice = true
    private var isUserScrubbing = false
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
        if (!isTvDevice) {
            topTouchBar.visibility = View.GONE
        }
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

    private fun detectTelevisionDevice(): Boolean {
        val uiModeManager = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        if (uiModeManager != null && uiModeManager.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION) {
            return true
        }
        val pm = packageManager
        if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) {
            return true
        }
        return !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        isTvDevice = detectTelevisionDevice()

        if (!isTvDevice) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            WindowCompat.setDecorFitsSystemWindows(window, false)
            WindowInsetsControllerCompat(window, window.decorView).apply {
                hide(WindowInsetsCompat.Type.systemBars())
                systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        }

        setContentView(R.layout.activity_player)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        if (PlayerSession.items.isEmpty()) {
            finish()
            return
        }

        playerRoot = findViewById(R.id.player_root)
        videoLayout = findViewById(R.id.video_layout)
        bufferingView = findViewById(R.id.buffering)
        messageView = findViewById(R.id.message)
        topTouchBar = findViewById(R.id.top_touch_bar)
        osdView = findViewById(R.id.osd)
        titleView = findViewById(R.id.title)
        indexView = findViewById(R.id.index)
        progressBar = findViewById(R.id.progress)
        timeView = findViewById(R.id.time)
        touchControls = findViewById(R.id.touch_controls)
        tvHint = findViewById(R.id.tv_hint)
        btnClose = findViewById(R.id.btn_close)
        btnTracks = findViewById(R.id.btn_tracks)
        btnPrev = findViewById(R.id.btn_prev)
        btnRew = findViewById(R.id.btn_rew)
        btnPlayPause = findViewById(R.id.btn_play_pause)
        btnFfwd = findViewById(R.id.btn_ffwd)
        btnNext = findViewById(R.id.btn_next)

        configureControlsForDevice()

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

    @SuppressLint("ClickableViewAccessibility")
    private fun configureControlsForDevice() {
        if (isTvDevice) {
            topTouchBar.visibility = View.GONE
            touchControls.visibility = View.GONE
            tvHint.visibility = View.VISIBLE
            progressBar.isFocusable = false
            progressBar.isClickable = false
            progressBar.isEnabled = false
            progressBar.thumb = null
            return
        }

        val density = resources.displayMetrics.density
        val padH = (20 * density).toInt()
        val padV = (16 * density).toInt()
        osdView.setPadding(padH, padV, padH, padV)

        tvHint.visibility = View.GONE
        touchControls.visibility = View.VISIBLE
        topTouchBar.visibility = View.VISIBLE

        val hasPlaylist = PlayerSession.items.size > 1
        btnPrev.visibility = if (hasPlaylist) View.VISIBLE else View.GONE
        btnNext.visibility = if (hasPlaylist) View.VISIBLE else View.GONE

        btnClose.setOnClickListener {
            emitProgress("closed")
            finish()
        }
        btnTracks.setOnClickListener { showTracksDialog() }
        btnPrev.setOnClickListener { previous() }
        btnRew.setOnClickListener { seekBy(-10_000L) }
        btnPlayPause.setOnClickListener { togglePause() }
        btnFfwd.setOnClickListener { seekBy(10_000L) }
        btnNext.setOnClickListener { next() }

        progressBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onStartTrackingTouch(seekBar: SeekBar?) {
                isUserScrubbing = true
                handler.removeCallbacks(hideOsdRunnable)
            }

            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val dur = player.length.let { if (it > 0) it else lastDurationMs }
                if (dur > 0) {
                    val targetPos = (progress.toLong() * dur) / 1000L
                    timeView.text = "${formatTime(targetPos)} / ${formatTime(dur)}"
                }
            }

            override fun onStopTrackingTouch(seekBar: SeekBar?) {
                isUserScrubbing = false
                if (seekBar == null) return
                val dur = player.length.let { if (it > 0) it else lastDurationMs }
                if (dur > 1000L && player.isSeekable) {
                    val target = ((seekBar.progress.toLong() * dur) / 1000L).coerceIn(0L, dur - 1000L)
                    player.setTime(target)
                    lastPositionMs = target
                }
                showOsd(autoHide = true)
            }
        })

        val gestureDetector = GestureDetector(
            this,
            object : GestureDetector.SimpleOnGestureListener() {
                override fun onDown(e: MotionEvent): Boolean = true

                override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                    if (osdView.visibility == View.VISIBLE) {
                        handler.removeCallbacks(hideOsdRunnable)
                        osdView.visibility = View.GONE
                        topTouchBar.visibility = View.GONE
                        handler.removeCallbacks(osdTickRunnable)
                    } else {
                        showOsd(autoHide = true)
                    }
                    return true
                }

                override fun onDoubleTap(e: MotionEvent): Boolean {
                    val width = playerRoot.width.takeIf { it > 0 } ?: return false
                    when {
                        e.x < width * 0.35f -> seekBy(-10_000L)
                        e.x > width * 0.65f -> seekBy(10_000L)
                        else -> togglePause()
                    }
                    return true
                }
            }
        )

        videoLayout.isClickable = true
        videoLayout.setOnTouchListener { _, event ->
            gestureDetector.onTouchEvent(event)
            true
        }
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

    private fun updatePlayPauseButton(playing: Boolean) {
        if (!isTvDevice) {
            btnPlayPause.text = if (playing) "⏸ Pause" else "▶ Lire"
        }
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
                    updatePlayPauseButton(true)
                    prefetchNext()
                    handler.removeCallbacks(progressTickRunnable)
                    handler.postDelayed(progressTickRunnable, 10000)
                    Log.i(TAG, "item ${index + 1}/${PlayerSession.items.size} playing")
                }

                MediaPlayer.Event.Paused,
                MediaPlayer.Event.Stopped -> {
                    updatePlayPauseButton(false)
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
                    val errText = if (isTvDevice) {
                        "Lecture impossible. ↓ fichier suivant · Retour pour quitter"
                    } else {
                        "Lecture impossible. Utilisez Suivant ou Retour."
                    }
                    showError(errText)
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
        if (!isTvDevice) {
            topTouchBar.visibility = View.VISIBLE
        }
        updateOsdProgress()
        handler.removeCallbacks(osdTickRunnable)
        handler.postDelayed(osdTickRunnable, 1000)
        handler.removeCallbacks(hideOsdRunnable)
        if (autoHide) {
            handler.postDelayed(hideOsdRunnable, 5000)
        }
    }

    private fun updateOsdProgress() {
        if (isUserScrubbing) return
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
            updatePlayPauseButton(false)
            emitProgress("progress")
            showOsd(autoHide = false)
        } else {
            player.play()
            updatePlayPauseButton(true)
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
