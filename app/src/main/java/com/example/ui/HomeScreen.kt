package com.example.ui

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
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Radar
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.example.model.DiscoveredDevice
import com.example.model.LocalNetworkStatus
import com.example.model.SessionPhase
import com.example.ui.theme.LocalLiquidGlassColors

@Composable
fun HomeScreen(
    networkStatus: LocalNetworkStatus,
    discoveredDevices: List<DiscoveredDevice>,
    discoveryStatus: String,
    activeSendPhase: SessionPhase,
    activeReceivePhase: SessionPhase,
    onRefreshNetwork: () -> Unit,
    onNavigateSend: () -> Unit,
    onNavigateReceive: () -> Unit,
    onNavigateHistory: () -> Unit,
    onNavigateSettings: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val context = LocalContext.current
    val scroll = rememberScrollState()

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
                .padding(horizontal = 22.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            Column {
                // Top Bar: Logo + Name + History + Settings
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        DropLinkLogoMark(size = 44.dp)
                        Column {
                            Text(
                                text = "DropLink",
                                style = MaterialTheme.typography.headlineMedium,
                                color = glass.textPrimary
                            )
                            Text(
                                text = "Local Wi-Fi Sharing",
                                style = MaterialTheme.typography.labelMedium,
                                color = glass.textSecondary
                            )
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        IconButton(
                            onClick = onNavigateHistory,
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .background(glass.glassSurface)
                                .border(1.dp, glass.glassBorderTop, CircleShape)
                                .testTag("home_history_button")
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.History,
                                contentDescription = "Transfer History",
                                tint = glass.textPrimary
                            )
                        }
                        IconButton(
                            onClick = onNavigateSettings,
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .background(glass.glassSurface)
                                .border(1.dp, glass.glassBorderTop, CircleShape)
                                .testTag("home_settings_button")
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Settings,
                                contentDescription = "Settings",
                                tint = glass.textPrimary
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(22.dp))

                // Connection Status & Discovery Pill Row
                WifiStatusPill(
                    status = networkStatus,
                    onClick = onRefreshNetwork
                )

                Spacer(modifier = Modifier.height(10.dp))

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(horizontal = 4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Radar,
                        contentDescription = null,
                        tint = if (discoveredDevices.isNotEmpty()) glass.accent else glass.textSecondary,
                        modifier = Modifier.size(15.dp)
                    )
                    Text(
                        text = if (discoveredDevices.isNotEmpty()) {
                            "${discoveredDevices.size} DropLink device(s) nearby on Wi-Fi"
                        } else {
                            discoveryStatus
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = glass.textSecondary
                    )
                }
            }

            // Primary Dual Glass Action Cards
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 28.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp)
            ) {
                LiquidGlassInteractiveCard(
                    onClick = onNavigateSend,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("home_send_button"),
                    tintColor = glass.glassSurfaceElevated
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(60.dp)
                                .clip(RoundedCornerShape(20.dp))
                                .background(
                                    Brush.linearGradient(
                                        colors = listOf(Color(0xFF3898FF), glass.accent)
                                    )
                                ),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.ArrowUpward,
                                contentDescription = "Send Files",
                                tint = Color.White,
                                modifier = Modifier.size(30.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(18.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Send Files",
                                style = MaterialTheme.typography.headlineSmall,
                                color = glass.textPrimary
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "Share to Android, iPhone Safari, Mac, or PC on this Wi-Fi",
                                style = MaterialTheme.typography.bodyMedium,
                                color = glass.textSecondary
                            )
                        }
                    }
                }

                LiquidGlassInteractiveCard(
                    onClick = onNavigateReceive,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("home_receive_button"),
                    tintColor = glass.glassSurface
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(60.dp)
                                .clip(RoundedCornerShape(20.dp))
                                .background(glass.accentSoft)
                                .border(1.dp, glass.accent.copy(alpha = 0.28f), RoundedCornerShape(20.dp)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.ArrowDownward,
                                contentDescription = "Receive Files",
                                tint = glass.accent,
                                modifier = Modifier.size(30.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(18.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Receive Files",
                                style = MaterialTheme.typography.headlineSmall,
                                color = glass.textPrimary
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "Scan QR code, pick nearby device, or enter 6-digit code",
                                style = MaterialTheme.typography.bodyMedium,
                                color = glass.textSecondary
                            )
                        }
                    }
                }
            }

            // Minimal footer: active transfer shortcut if running, or quiet local-only note
            val sendRunning = activeSendPhase == SessionPhase.WAITING_FOR_RECEIVER ||
                activeSendPhase == SessionPhase.APPROVAL_PENDING ||
                activeSendPhase == SessionPhase.TRANSFERRING ||
                activeSendPhase == SessionPhase.PAUSED
            val rxRunning = activeReceivePhase == SessionPhase.TRANSFERRING ||
                activeReceivePhase == SessionPhase.PAUSED

            if (sendRunning || rxRunning) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(20.dp))
                        .background(glass.accentSoft)
                        .border(1.dp, glass.accent.copy(alpha = 0.35f), RoundedCornerShape(20.dp))
                        .clickable { if (sendRunning) onNavigateSend() else onNavigateReceive() }
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = if (sendRunning) "Active Send Session · Tap to view" else "Active Download · Tap to view",
                        style = MaterialTheme.typography.labelLarge,
                        color = glass.accent
                    )
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text(
                        text = "Support: hello.ahmad.digital@gmail.com",
                        style = MaterialTheme.typography.labelMedium,
                        color = glass.accent,
                        modifier = Modifier
                            .clickable {
                                runCatching {
                                    val mailIntent = Intent(Intent.ACTION_SENDTO).apply {
                                        data = Uri.parse("mailto:hello.ahmad.digital@gmail.com")
                                    }
                                    context.startActivity(mailIntent)
                                }
                            }
                            .testTag("home_support_email")
                    )
                    Text(
                        text = "Transfers stay strictly on your local Wi-Fi — never uploaded to the cloud.",
                        style = MaterialTheme.typography.labelMedium,
                        color = glass.textSecondary.copy(alpha = 0.85f)
                    )
                }
            }
        }
    }
}
