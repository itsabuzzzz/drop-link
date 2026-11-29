package com.example.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import com.example.model.LocalNetworkStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.net.Inet4Address
import java.net.NetworkInterface

class LocalNetworkMonitor(context: Context) {

    private val connectivityManager =
        context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    private val _status = MutableStateFlow(readCurrentStatus())
    val status: StateFlow<LocalNetworkStatus> = _status.asStateFlow()

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = refresh()
        override fun onLost(network: Network) = refresh()
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = refresh()
    }

    fun startMonitoring() {
        refresh()
        runCatching {
            val request = NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build()
            connectivityManager.registerNetworkCallback(request, callback)
        }
    }

    fun stopMonitoring() {
        runCatching { connectivityManager.unregisterNetworkCallback(callback) }
    }

    fun refresh() {
        _status.value = readCurrentStatus()
    }

    private fun readCurrentStatus(): LocalNetworkStatus {
        val activeWifi = hasActiveWifiTransport()
        val lanIp = findLocalLanIpv4Address()

        return when {
            lanIp != null && activeWifi -> LocalNetworkStatus(
                isWifiConnected = true,
                isHotspotOrLan = false,
                localIpAddress = lanIp,
                networkLabel = "Wi-Fi Connected",
                diagnosticNote = "Ready for local Wi-Fi transfers on $lanIp."
            )
            lanIp != null -> LocalNetworkStatus(
                isWifiConnected = true,
                isHotspotOrLan = true,
                localIpAddress = lanIp,
                networkLabel = "Local Hotspot / LAN",
                diagnosticNote = "Local interface active on $lanIp. Ensure peer is on the same hotspot or Wi-Fi."
            )
            else -> LocalNetworkStatus(
                isWifiConnected = false,
                isHotspotOrLan = false,
                localIpAddress = null,
                networkLabel = "Not Connected",
                diagnosticNote = "Connect both devices to the same Wi-Fi network or mobile hotspot to transfer files."
            )
        }
    }

    private fun hasActiveWifiTransport(): Boolean {
        return runCatching {
            @Suppress("DEPRECATION")
            val networks = connectivityManager.allNetworks
            networks.any { net ->
                val caps = connectivityManager.getNetworkCapabilities(net)
                caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
            }
        }.getOrDefault(false)
    }

    companion object {
        fun findLocalLanIpv4Address(): String? {
            return runCatching {
                val interfaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
                val candidates = mutableListOf<Pair<Int, String>>()
                for (iface in interfaces) {
                    if (!iface.isUp || iface.isLoopback) continue
                    val name = iface.name.lowercase()
                    if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun")) {
                        continue
                    }
                    val priority = when {
                        name.startsWith("wlan") -> 0
                        name.startsWith("ap") || name.startsWith("swlan") -> 1
                        name.startsWith("eth") -> 2
                        else -> 3
                    }
                    for (addr in iface.inetAddresses.toList()) {
                        if (addr is Inet4Address && !addr.isLoopbackAddress) {
                            val ip = addr.hostAddress ?: continue
                            if (isPrivateLanIpv4(ip)) {
                                candidates.add(priority to ip)
                            }
                        }
                    }
                }
                candidates.minByOrNull { it.first }?.second
            }.getOrNull()
        }

        fun isPrivateLanIpv4(host: String): Boolean {
            val clean = host.trim().lowercase()
            if (clean == "127.0.0.1" || clean == "localhost") return true
            val parts = clean.split(".")
            if (parts.size != 4) return false
            val octets = parts.map { it.toIntOrNull() ?: return false }
            if (octets.any { it < 0 || it > 255 }) return false
            val a = octets[0]
            val b = octets[1]
            return when {
                a == 10 -> true
                a == 172 && b in 16..31 -> true
                a == 192 && b == 168 -> true
                a == 169 && b == 254 -> true
                else -> false
            }
        }
    }
}
