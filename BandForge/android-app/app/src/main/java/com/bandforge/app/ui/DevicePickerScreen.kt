package com.bandforge.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bluetooth
import androidx.compose.material.icons.filled.BluetoothConnected
import androidx.compose.material.icons.filled.BluetoothDisabled
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.model.WatchDevice
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.DashedAddCard
import com.bandforge.app.ui.components.ScreenHeader
import com.bandforge.app.ui.components.StatusPill
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextPrimary
import com.bandforge.app.ui.theme.TextSecondary
import kotlinx.coroutines.launch

@Composable
fun DevicePickerScreen(
    repository: DefaultBandForgeRepository,
    onOpenWatch: (WatchDevice) -> Unit,
    onAddWatch: () -> Unit
) {
    val devices by repository.devices.collectAsState()
    val status by repository.bandStatus.collectAsState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 24.dp)
    ) {
        ScreenHeader(
            title = "Your Devices",
            subtitle = "Tap a watch to open its workspace"
        )

        if (devices.isEmpty()) {
            BandForgeCard(padding = 20.dp) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = "No watch paired yet",
                        style = MaterialTheme.typography.titleMedium,
                        color = TextPrimary
                    )
                    Text(
                        text = "Pair your Mi Band 8 from the add-watch flow and it will appear here.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextSecondary
                    )
                }
            }
        }

        devices.forEach { device ->
            val isConnectedDevice = status.connected && status.address.equals(device.macAddress, ignoreCase = true)
            BandForgeCard(padding = 16.dp) {
                Column(
                    modifier = Modifier.clickable { onOpenWatch(device) },
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = if (isConnectedDevice) Icons.Filled.BluetoothConnected else Icons.Filled.Bluetooth,
                            contentDescription = null,
                            tint = if (isConnectedDevice) Mint else TextSecondary
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = device.name.ifBlank { "Mi Band 8" },
                                style = MaterialTheme.typography.titleMedium,
                                color = TextPrimary
                            )
                            Text(
                                text = device.macAddress,
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                            Text(
                                text = device.model,
                                style = MaterialTheme.typography.labelSmall,
                                color = TextSecondary
                            )
                        }
                        StatusPill(
                            connected = isConnectedDevice,
                            text = if (isConnectedDevice) "Connected" else "Disconnected"
                        )
                    }

                    if (isConnectedDevice) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "Battery ${status.batteryPercent}%",
                                style = MaterialTheme.typography.bodySmall,
                                color = Mint
                            )
                            Spacer(modifier = Modifier.width(12.dp))
                            Text(
                                text = "RSSI ${status.rssi} dBm",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (!isConnectedDevice) {
                            Button(
                                onClick = {
                                    busy = device.macAddress
                                    scope.launch {
                                        repository.connectBand()
                                        busy = ""
                                    }
                                    onOpenWatch(device)
                                },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = Emerald,
                                    contentColor = Color(0xFF04120D)
                                )
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Bluetooth,
                                    contentDescription = null,
                                    modifier = Modifier.padding(end = 6.dp)
                                )
                                Text(text = if (busy == device.macAddress) "Opening..." else "Open / Connect")
                            }
                        } else {
                            ActionButton(
                                text = "Open Workspace",
                                onClick = { onOpenWatch(device) },
                                icon = Icons.Filled.BluetoothConnected,
                                filled = true
                            )
                            ActionButton(
                                text = "Disconnect",
                                onClick = {
                                    scope.launch { repository.disconnectBand() }
                                },
                                icon = Icons.Filled.BluetoothDisabled,
                                filled = false
                            )
                        }
                        ActionButton(
                            text = "Forget",
                            onClick = {
                                scope.launch { repository.forgetWatch() }
                            },
                            icon = Icons.Filled.Delete,
                            filled = false
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
        DashedAddCard(
            text = "+ Add Another Watch",
            onClick = onAddWatch
        )
    }
}

@Composable
fun AddWatchScreen(
    repository: DefaultBandForgeRepository,
    onBack: () -> Unit,
    onPaired: (String) -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 24.dp)
    ) {
        ScreenHeader(
            title = "Add a Watch",
            subtitle = "Pair another Mi Band 8",
            onBack = onBack
        )
        Column(modifier = Modifier.padding(horizontal = 16.dp)) {
            BandPairingPanel(
                repository = repository,
                onPaired = onPaired,
                autoAdvance = false
            )
        }
    }
}
