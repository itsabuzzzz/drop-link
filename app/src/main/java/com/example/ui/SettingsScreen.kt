package com.example.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.example.model.AppSettings
import com.example.model.LocalNetworkStatus
import com.example.model.ThemePreference
import com.example.ui.theme.LocalLiquidGlassColors

@Composable
fun SettingsScreen(
    settings: AppSettings,
    networkStatus: LocalNetworkStatus,
    onUpdateDeviceName: (String) -> Unit,
    onUpdateTheme: (ThemePreference) -> Unit,
    onOpenHistory: () -> Unit,
    onBack: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val context = LocalContext.current
    val scroll = rememberScrollState()
    var nameDraft by remember(settings.deviceName) { mutableStateOf(settings.deviceName) }

    val cameraGranted = ContextCompat.checkSelfPermission(
        context, Manifest.permission.CAMERA
    ) == PackageManager.PERMISSION_GRANTED

    val notifGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ContextCompat.checkSelfPermission(
            context, Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
    } else true

    Box(
        modifier = Modifier
            .fillMaxSize()
            .systemBarsPadding(),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 580.dp)
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(horizontal = 20.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .background(glass.glassSurface)
                        .border(1.dp, glass.glassBorderTop, CircleShape)
                        .testTag("settings_back_button")
                ) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = glass.textPrimary)
                }
                Spacer(modifier = Modifier.width(12.dp))
                Text("Settings", style = MaterialTheme.typography.headlineSmall, color = glass.textPrimary)
            }

            // Device Identity (uses real Android Device Name)
            LiquidGlassCard(elevated = true) {
                Text("Device Identity", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = "Uses your device name on local Wi-Fi.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = glass.textSecondary
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OutlinedTextField(
                        value = nameDraft,
                        onValueChange = { nameDraft = it.take(32) },
                        singleLine = true,
                        label = { Text("Device Name") },
                        modifier = Modifier.weight(1f).testTag("device_name_input"),
                        shape = RoundedCornerShape(16.dp)
                    )
                    Button(
                        onClick = {
                            onUpdateDeviceName(nameDraft)
                            Toast.makeText(context, "Device name saved", Toast.LENGTH_SHORT).show()
                        },
                        modifier = Modifier.height(52.dp).testTag("save_device_name_button"),
                        shape = RoundedCornerShape(16.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = glass.accent)
                    ) {
                        Text("Save", color = Color.White)
                    }
                }
            }

            // Theme
            LiquidGlassCard {
                Text("Appearance", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .background(glass.glassSurface)
                        .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(18.dp))
                        .padding(4.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    val options = listOf(
                        ThemePreference.SYSTEM to "Auto",
                        ThemePreference.LIGHT to "Light",
                        ThemePreference.DARK to "Dark"
                    )
                    options.forEach { (pref, label) ->
                        val active = settings.themePreference == pref
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(42.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(if (active) glass.accent else Color.Transparent)
                                .clickable { onUpdateTheme(pref) }
                                .testTag("theme_option_${pref.name.lowercase()}"),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelLarge,
                                color = if (active) Color.White else glass.textSecondary
                            )
                        }
                    }
                }
            }

            // Permissions Status (without battery optimization button)
            LiquidGlassCard {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Rounded.Security, contentDescription = null, tint = glass.accent)
                    Text("Permissions Status", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                }
                Spacer(modifier = Modifier.height(10.dp))
                PermissionStatusRow("Local Wi-Fi / LAN", if (networkStatus.isWifiConnected) "Connected" else "Offline", networkStatus.isWifiConnected)
                PermissionStatusRow("Camera (QR Scanner)", if (cameraGranted) "Granted" else "Asked on scan", cameraGranted)
                PermissionStatusRow("Notifications", if (notifGranted) "Granted" else "Not granted", notifGranted)
            }

            // History Shortcut
            LiquidGlassInteractiveCard(onClick = onOpenHistory) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon(Icons.Rounded.History, contentDescription = null, tint = glass.accent)
                        Column {
                            Text("Manage Transfer History", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                            Text("View, open, share, or clear saved logs", style = MaterialTheme.typography.bodyMedium, color = glass.textSecondary)
                        }
                    }
                }
            }

            // App Info
            LiquidGlassCard(contentPadding = 16.dp) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Icon(Icons.Rounded.Info, contentDescription = null, tint = glass.accent)
                    Column {
                        Text("DropLink v1.0", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                        Text(
                            text = "Same Wi-Fi Only · Zero Cloud · SHA-256 Verified",
                            style = MaterialTheme.typography.labelMedium,
                            color = glass.textSecondary
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PermissionStatusRow(label: String, status: String, ok: Boolean) {
    val glass = LocalLiquidGlassColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = glass.textPrimary)
        Text(
            text = status,
            style = MaterialTheme.typography.labelLarge,
            color = if (ok) glass.success else glass.warning
        )
    }
}
