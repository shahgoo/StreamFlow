package com.streamflow.tv

import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

/** Unlocks Alldebrid links on a single background executor without ever logging keys or stream URLs. */
object AlldebridUnlocker {
    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    fun unlock(apiKey: String, link: String, callback: (url: String?, error: String?) -> Unit) {
        executor.execute {
            var resolvedUrl: String? = null
            var errorMsg: String? = null
            var conn: HttpURLConnection? = null
            try {
                val encKey = URLEncoder.encode(apiKey.trim(), "UTF-8")
                val encLink = URLEncoder.encode(link.trim(), "UTF-8")
                val endpoint = URL("https://api.alldebrid.com/v4.1/link/unlock?agent=StreamFlowApp&apikey=$encKey&link=$encLink")
                conn = (endpoint.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10000
                    readTimeout = 15000
                }
                val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
                val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
                val json = JSONObject(body)
                if (json.optString("status") == "success") {
                    resolvedUrl = json.optJSONObject("data")?.optString("link")?.takeIf { it.isNotBlank() }
                    if (resolvedUrl == null) {
                        errorMsg = "Lien débridé vide"
                    }
                } else {
                    errorMsg = json.optJSONObject("error")?.optString("message")
                        ?.takeIf { it.isNotBlank() } ?: "Erreur Alldebrid"
                }
            } catch (e: Exception) {
                errorMsg = e.message ?: "Erreur réseau"
            } finally {
                conn?.disconnect()
            }

            mainHandler.post {
                callback(resolvedUrl, errorMsg)
            }
        }
    }
}
