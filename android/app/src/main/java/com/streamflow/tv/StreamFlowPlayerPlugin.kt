package com.streamflow.tv

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "StreamFlowPlayer")
class StreamFlowPlayerPlugin : Plugin() {

    companion object {
        private const val VLC_PACKAGE = "org.videolan.vlc"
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

        // Target VideoPlayerActivity directly so VLC does not bounce through StartActivity
        // and immediately close the startActivityForResult session.
        val directIntent = buildBaseIntent().apply {
            component = ComponentName(VLC_PACKAGE, "org.videolan.vlc.gui.video.VideoPlayerActivity")
        }

        if (directIntent.resolveActivity(context.packageManager) != null) {
            try {
                startActivityForResult(call, directIntent, "handleVlcResult")
                return
            } catch (_: ActivityNotFoundException) {
                // Fall back to generic VLC package launch below
            }
        }

        val fallbackIntent = buildBaseIntent().apply {
            setPackage(VLC_PACKAGE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        if (fallbackIntent.resolveActivity(context.packageManager) == null) {
            call.reject("VLC is not installed", "VLC_NOT_INSTALLED")
            return
        }

        try {
            activity.startActivity(fallbackIntent)
            call.resolve(
                JSObject()
                    .put("positionMs", -1L)
                    .put("durationMs", 0L)
            )
        } catch (_: ActivityNotFoundException) {
            call.reject("VLC is not installed", "VLC_NOT_INSTALLED")
        }
    }

    @ActivityCallback
    private fun handleVlcResult(call: PluginCall?, result: ActivityResult) {
        val data = result.data
        val pos = data?.getLongExtra("extra_position", 0L) ?: 0L
        val dur = data?.getLongExtra("extra_duration", 0L) ?: 0L
        call?.resolve(
            JSObject()
                .put("positionMs", pos)
                .put("durationMs", dur)
        )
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
