package com.streamflow.tv

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "StreamFlowPlayer")
class StreamFlowPlayerPlugin : Plugin() {

    companion object {
        private const val VLC_PACKAGE = "org.videolan.vlc"
    }

    override fun load() {
        PlayerEventBus.sink = { data -> notifyListeners("playerEvent", data, true) }
    }

    @PluginMethod
    fun play(call: PluginCall) {
        val arr = call.getArray("items")
        if (arr == null || arr.length() == 0) {
            call.reject("items required", "ITEMS_REQUIRED")
            return
        }
        val list = mutableListOf<PlayerSession.Item>()
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            list.add(
                PlayerSession.Item(
                    o.optString("title", "Vidéo"),
                    o.optString("url", "").takeIf { it.isNotBlank() },
                    o.optString("link", "").takeIf { it.isNotBlank() },
                    o.optLong("startPositionMs", 0L)
                )
            )
        }
        PlayerSession.items = list
        PlayerSession.startIndex = call.getInt("startIndex") ?: 0
        PlayerSession.apiKey = call.getString("apiKey") ?: ""
        PlayerSession.networkCachingMs = call.getInt("networkCachingMs") ?: 3000
        activity.startActivity(Intent(context, PlayerActivity::class.java))
        call.resolve()
    }

    @PluginMethod
    fun isVlcInstalled(call: PluginCall) {
        val installed = try {
            context.packageManager.getPackageInfo(VLC_PACKAGE, 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
        call.resolve(JSObject().put("installed", installed))
    }

    @PluginMethod
    fun openInVlc(call: PluginCall) {
        val url = call.getString("url")?.trim()
        if (url.isNullOrEmpty()) {
            call.reject("URL is required", "URL_REQUIRED")
            return
        }

        val title = call.getString("title") ?: ""
        val positionMs = call.getLong("positionMs") ?: 0L

        fun buildBaseIntent(): Intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndTypeAndNormalize(Uri.parse(url), "video/*")
            putExtra("title", title)
            if (positionMs > 0L) {
                putExtra("position", positionMs)
                putExtra("from_start", false)
            } else {
                putExtra("from_start", true)
            }
        }

        // VLC's VideoPlayerActivity is singleTask and relaunches itself in its own task;
        // starting it for result cancels playback immediately, so always use a new task.
        val directIntent = buildBaseIntent().apply {
            component = ComponentName(VLC_PACKAGE, "org.videolan.vlc.gui.video.VideoPlayerActivity")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val fallbackIntent = buildBaseIntent().apply {
            setPackage(VLC_PACKAGE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        val pm = context.packageManager
        val intentToLaunch = when {
            directIntent.resolveActivity(pm) != null -> directIntent
            fallbackIntent.resolveActivity(pm) != null -> fallbackIntent
            else -> null
        }
        if (intentToLaunch == null) {
            call.reject("VLC is not installed", "VLC_NOT_INSTALLED")
            return
        }

        try {
            activity.startActivity(intentToLaunch)
            // External VLC cannot report its position back when launched in its own task
            call.resolve(
                JSObject()
                    .put("positionMs", -1L)
                    .put("durationMs", 0L)
            )
        } catch (_: ActivityNotFoundException) {
            call.reject("VLC is not installed", "VLC_NOT_INSTALLED")
        }
    }

    @PluginMethod
    fun openPlayStore(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().takeUnless { it.isNullOrEmpty() } ?: VLC_PACKAGE
        val marketIntent = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$pkg")).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            activity.startActivity(marketIntent)
            call.resolve()
        } catch (_: ActivityNotFoundException) {
            val webIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://play.google.com/store/apps/details?id=$pkg")
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                activity.startActivity(webIntent)
                call.resolve()
            } catch (e: Exception) {
                call.reject("Unable to open Play Store: ${e.message}", "PLAY_STORE_UNAVAILABLE")
            }
        }
    }
}
