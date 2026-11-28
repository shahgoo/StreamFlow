package com.streamflow.tv

import com.getcapacitor.JSObject

/** In-memory hand-off between the Capacitor plugin and PlayerActivity (never persisted, never logged). */
object PlayerSession {
    data class Item(val title: String, var url: String?, val link: String?, val startPositionMs: Long)
    var items: MutableList<Item> = mutableListOf()
    var startIndex: Int = 0
    var apiKey: String = ""
    var networkCachingMs: Int = 3000
}

/** Bridges native player events back to the WebView through the plugin. */
object PlayerEventBus {
    @Volatile var sink: ((JSObject) -> Unit)? = null
    fun emit(type: String, index: Int, positionMs: Long, durationMs: Long, message: String? = null) {
        val o = JSObject()
            .put("type", type).put("index", index)
            .put("positionMs", positionMs).put("durationMs", durationMs)
        if (message != null) o.put("message", message)
        sink?.invoke(o)
    }
}
