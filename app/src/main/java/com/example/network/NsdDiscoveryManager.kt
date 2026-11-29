package com.example.network

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import com.example.model.DiscoveredDevice
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class NsdDiscoveryManager(context: Context) {

    private val appContext = context.applicationContext
    private val nsdManager = appContext.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val wifiManager = appContext.getSystemService(Context.WIFI_SERVICE) as WifiManager

    private val _discoveredDevices = MutableStateFlow<List<DiscoveredDevice>>(emptyList())
    val discoveredDevices: StateFlow<List<DiscoveredDevice>> = _discoveredDevices.asStateFlow()

    private val _discoveryStatus = MutableStateFlow("Idle")
    val discoveryStatus: StateFlow<String> = _discoveryStatus.asStateFlow()

    private var registrationListener: NsdManager.RegistrationListener? = null
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var registeredServiceName: String? = null

    companion object {
        const val SERVICE_TYPE = "_droplink._tcp."
    }

    fun registerService(deviceName: String, port: Int, sessionId: String, mode: String) {
        unregisterService()
        val safeName = "DropLink-${deviceName.replace(Regex("[^A-Za-z0-9_-]"), "").take(12).ifEmpty { "Device" }}-${sessionId.take(4)}"
        val serviceInfo = NsdServiceInfo().apply {
            serviceName = safeName
            serviceType = SERVICE_TYPE
            setPort(port)
            setAttribute("v", "1.0")
            setAttribute("name", deviceName.take(28))
            setAttribute("type", "Android")
            setAttribute("sid", sessionId.take(12))
            setAttribute("mode", mode)
        }

        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(info: NsdServiceInfo) {
                registeredServiceName = info.serviceName
            }

            override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                registeredServiceName = null
            }

            override fun onServiceUnregistered(info: NsdServiceInfo) {
                registeredServiceName = null
            }

            override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) {}
        }

        registrationListener = listener
        runCatching {
            nsdManager.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, listener)
        }
    }

    fun unregisterService() {
        registrationListener?.let { listener ->
            runCatching { nsdManager.unregisterService(listener) }
        }
        registrationListener = null
        registeredServiceName = null
    }

    fun startDiscovery() {
        stopDiscovery()
        _discoveredDevices.value = emptyList()
        _discoveryStatus.value = "Scanning local Wi-Fi..."

        runCatching {
            multicastLock = wifiManager.createMulticastLock("droplink_nsd_lock").apply {
                setReferenceCounted(false)
                acquire()
            }
        }

        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {
                _discoveryStatus.value = "Scanning local Wi-Fi..."
            }

            override fun onServiceFound(service: NsdServiceInfo) {
                if (!service.serviceType.contains("droplink")) return
                if (service.serviceName == registeredServiceName) return
                resolveService(service)
            }

            override fun onServiceLost(service: NsdServiceInfo) {
                _discoveredDevices.value = _discoveredDevices.value.filterNot {
                    it.serviceName == service.serviceName
                }
            }

            override fun onDiscoveryStopped(serviceType: String) {
                _discoveryStatus.value = "Discovery paused"
            }

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                _discoveryStatus.value = "Local discovery blocked (code $errorCode). Use QR or manual code."
                stopDiscovery()
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                runCatching { nsdManager.stopServiceDiscovery(this) }
            }
        }

        discoveryListener = listener
        runCatching {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        }.onFailure {
            _discoveryStatus.value = "Local discovery unavailable. Use QR or manual code."
        }
    }

    @Suppress("DEPRECATION")
    private fun resolveService(service: NsdServiceInfo) {
        runCatching {
            nsdManager.resolveService(service, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}

                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    val host = serviceInfo.host?.hostAddress ?: return
                    if (!LocalNetworkMonitor.isPrivateLanIpv4(host)) return
                    val port = serviceInfo.port
                    if (port <= 0) return

                    val attrs = serviceInfo.attributes
                    val name = attrs["name"]?.let { String(it, Charsets.UTF_8) }
                        ?: serviceInfo.serviceName.removePrefix("DropLink-")
                    val devType = attrs["type"]?.let { String(it, Charsets.UTF_8) } ?: "Android"
                    val sid = attrs["sid"]?.let { String(it, Charsets.UTF_8) } ?: ""
                    val mode = attrs["mode"]?.let { String(it, Charsets.UTF_8) } ?: "send"

                    val discovered = DiscoveredDevice(
                        serviceName = serviceInfo.serviceName,
                        deviceName = name,
                        deviceType = devType,
                        host = host,
                        port = port,
                        sessionId = sid,
                        mode = mode,
                        lastSeenMs = System.currentTimeMillis()
                    )

                    val current = _discoveredDevices.value.toMutableList()
                    val idx = current.indexOfFirst { it.serviceName == discovered.serviceName || (it.host == host && it.port == port) }
                    if (idx >= 0) {
                        current[idx] = discovered
                    } else {
                        current.add(discovered)
                    }
                    _discoveredDevices.value = current
                    _discoveryStatus.value = "${current.size} device(s) found on Wi-Fi"
                }
            })
        }
    }

    fun stopDiscovery() {
        discoveryListener?.let { listener ->
            runCatching { nsdManager.stopServiceDiscovery(listener) }
        }
        discoveryListener = null
        runCatching {
            if (multicastLock?.isHeld == true) {
                multicastLock?.release()
            }
        }
        multicastLock = null
    }
}
