package com.example.qr

import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import com.example.model.QrConnectionPayload
import com.example.network.LocalNetworkMonitor
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel

object QrCodeHelper {

    fun buildSessionUrl(
        host: String,
        port: Int,
        code: String,
        sessionId: String = "",
        mode: String = "send"
    ): String {
        val sidPart = if (sessionId.isNotBlank()) "&sid=${sessionId.take(12)}" else ""
        val modePart = if (mode == "receive") "&mode=receive" else ""
        return "http://$host:$port/?v=1$modePart$sidPart&code=$code"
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

    fun parseQrPayload(raw: String): QrConnectionPayload? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        return runCatching {
            val uri = Uri.parse(trimmed)
            val host = uri.host ?: return null
            if (!LocalNetworkMonitor.isPrivateLanIpv4(host)) return null
            val port = uri.port.takeIf { it in 1..65535 } ?: 53318
            val code = uri.getQueryParameter("code")?.filter { it.isDigit() }?.take(6).orEmpty()
            val mode = uri.getQueryParameter("mode") ?: "send"
            if (code.length != 6) return null
            QrConnectionPayload(
                host = host,
                port = port,
                code = code,
                mode = mode,
                rawUrl = trimmed
            )
        }.getOrNull()
    }
}
