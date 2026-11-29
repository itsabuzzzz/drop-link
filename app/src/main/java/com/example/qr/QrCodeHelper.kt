package com.example.qr

import android.graphics.Bitmap
import android.graphics.Color
import com.example.model.QrConnectionPayload
import com.example.network.LocalNetworkMonitor
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.net.URI
import java.net.URLDecoder

object QrCodeHelper {

    val DEFAULT_CAPABILITIES = listOf("dl", "ul", "range", "sha256")

    fun buildSessionUrl(
        host: String,
        port: Int,
        code: String,
        sessionId: String = "",
        mode: String = "send",
        expiresAtMs: Long = 0L,
        capabilities: List<String> = DEFAULT_CAPABILITIES
    ): String {
        val cleanHost = host.trim()
        val cleanCode = code.filter { it.isDigit() }.take(6)
        val sidPart = if (sessionId.isNotBlank()) "&sid=${sessionId.take(12)}" else ""
        val modePart = if (mode == "receive") "&mode=receive" else ""
        val expPart = if (expiresAtMs > 0L) "&exp=$expiresAtMs" else ""
        val capsPart = if (capabilities.isNotEmpty()) "&caps=${capabilities.joinToString(",")}" else ""
        return "http://$cleanHost:$port/?v=1$modePart$sidPart&code=$cleanCode$expPart$capsPart"
    }

    fun generateQrBitmap(content: String, sizePx: Int = 640): Bitmap {
        val hints = mapOf(
            EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
            EncodeHintType.MARGIN to 1
        )
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
        val width = matrix.width
        val height = matrix.height
        val pixels = IntArray(width * height)
        val darkInk = Color.rgb(15, 23, 42) // ObsidianInk
        val bgWhite = Color.WHITE
        for (y in 0 until height) {
            val offset = y * width
            for (x in 0 until width) {
                pixels[offset + x] = if (matrix[x, y]) darkInk else bgWhite
            }
        }
        return Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
            setPixels(pixels, 0, width, 0, 0, width, height)
        }
    }

    fun parseQrPayload(raw: String, nowMs: Long = System.currentTimeMillis()): QrConnectionPayload? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        return runCatching {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host ?: return null
            if (!LocalNetworkMonitor.isPrivateLanIpv4(host)) return null
            val port = uri.port.takeIf { it in 1..65535 } ?: if (uri.port == -1) 53318 else return null

            val params = parseQueryParams(uri.rawQuery.orEmpty())
            val version = params["v"]
            if (version != null && version != "1" && version != "1.0") return null

            val code = params["code"]?.trim().orEmpty()
            if (code.length != 6 || !code.all { it.isDigit() }) return null

            val modeRaw = params["mode"]?.trim()?.lowercase()
            val mode = if (modeRaw == "receive") "receive" else "send"
            val sessionId = params["sid"]?.trim().orEmpty()

            val expRaw = params["exp"]?.trim()
            val expiresAtMs = if (!expRaw.isNullOrEmpty()) {
                val parsedExp = expRaw.toLongOrNull() ?: return null
                if (parsedExp <= 0L || parsedExp <= nowMs) return null
                parsedExp
            } else {
                null
            }

            val caps = params["caps"]
                ?.split(",")
                ?.map { it.trim() }
                ?.filter { it.isNotEmpty() }
                .orEmpty()

            QrConnectionPayload(
                host = host,
                port = port,
                code = code,
                sessionId = sessionId,
                mode = mode,
                expiresAtMs = expiresAtMs,
                capabilities = caps,
                rawUrl = trimmed
            )
        }.getOrNull()
    }

    private fun parseQueryParams(rawQuery: String): Map<String, String> {
        if (rawQuery.isBlank()) return emptyMap()
        val map = linkedMapOf<String, String>()
        for (pair in rawQuery.split("&")) {
            if (pair.isEmpty()) continue
            val eqIdx = pair.indexOf('=')
            val key = if (eqIdx >= 0) pair.substring(0, eqIdx) else pair
            val value = if (eqIdx >= 0) pair.substring(eqIdx + 1) else ""
            val decodedKey = URLDecoder.decode(key, "UTF-8")
            val decodedVal = URLDecoder.decode(value, "UTF-8")
            map[decodedKey] = decodedVal
        }
        return map
    }
}
