package com.bandforge.app.ui

import android.accounts.Account
import android.accounts.AccountManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.bandforge.app.R
import com.bandforge.app.data.DefaultBandForgeRepository
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.KeyValueRow
import com.bandforge.app.ui.theme.Crimson
import com.bandforge.app.ui.theme.Emerald
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import com.google.android.gms.auth.GoogleAuthUtil
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInAccount
import com.google.android.gms.auth.api.signin.GoogleSignInClient
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.Scopes
import com.google.android.gms.common.api.ApiException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * GoogleAccount is a small Compose helper that owns the official
 * GoogleSignIn + GoogleAuthUtil flow for Gmail, Chat, Tasks, Calendar and Keep.
 *
 * The UI layer keeps no tokens of its own: the OAuth access token produced here is
 * handed to [DefaultBandForgeRepository.signInGoogle] which persists it in SecureStore.
 */

@Composable
fun GoogleSignInCard(
    repository: DefaultBandForgeRepository,
    onSignedIn: (() -> Unit)? = null,
    showActions: Boolean = true
) {
    val status by repository.googleStatus.collectAsState()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }

    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.data == null) {
            error = "Google sign-in was cancelled"
            return@rememberLauncherForActivityResult
        }
        val task = GoogleSignIn.getSignedInAccountFromIntent(result.data)
        try {
            val account: GoogleSignInAccount = task.getResult(ApiException::class.java)
            val email = account.email.orEmpty()
            if (email.isBlank()) {
                error = "Google account has no email"
                return@rememberLauncherForActivityResult
            }
            scope.launch {
                busy = true
                error = ""
                val tokenResult = withContext(Dispatchers.IO) {
                    requestAccessToken(context, arrayOf(
                        "https://www.googleapis.com/auth/gmail.modify",
                        "https://www.googleapis.com/auth/chat.messages",
                        "https://www.googleapis.com/auth/tasks",
                        "https://www.googleapis.com/auth/calendar",
                        Scopes.DRIVE_FILE
                    ))
                }
                tokenResult.onSuccess { token ->
                    val signIn = repository.signInGoogle(token, email)
                    busy = false
                    if (signIn.isSuccess) {
                        onSignedIn?.invoke()
                    } else {
                        error = signIn.exceptionOrNull()?.message ?: "Sign-in failed"
                    }
                }.onFailure { throwable ->
                    busy = false
                    error = "Could not obtain a Google access token: ${throwable.message}"
                }
            }
        } catch (e: ApiException) {
            error = "Google sign-in failed (${e.statusCode})"
        }
    }

    BandForgeCard(padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                text = if (status.email.isBlank()) "Google account" else status.email,
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurface
            )
            KeyValueRow("Gmail", if (status.gmailConnected) "Connected" else "Not connected", if (status.gmailConnected) Mint else TextSecondary)
            KeyValueRow("Google Chat", if (status.chatConnected) "Connected" else "Not connected", if (status.chatConnected) Mint else TextSecondary)
            KeyValueRow("Tasks", if (status.tasksConnected) "Connected" else "Not connected", if (status.tasksConnected) Mint else TextSecondary)
            KeyValueRow("Calendar", if (status.calendarConnected) "Connected" else "Not connected", if (status.calendarConnected) Mint else TextSecondary)
            KeyValueRow("Keep notes", if (status.keepConnected) "Connected" else "Not connected", if (status.keepConnected) Mint else TextSecondary)
            if (error.isNotBlank()) {
                Text(text = error, style = MaterialTheme.typography.bodySmall, color = Crimson)
            }
            if (showActions) {
                Spacer(modifier = Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            busy = true
                            launchGoogleSignIn(context, launcher)
                        },
                        enabled = !busy,
                        colors = ButtonDefaults.buttonColors(containerColor = Emerald)
                    ) {
                        Text(text = if (busy) "Connecting..." else "Sign in with Google")
                    }
                    if (status.email.isNotBlank()) {
                        OutlinedButton(
                            onClick = {
                                scope.launch {
                                    repository.signOutGoogle()
                                    disconnectGoogle(context)
                                }
                            }
                        ) {
                            Text(text = "Disconnect")
                        }
                    }
                }
            }
        }
    }
}

private fun buildClient(context: Context): GoogleSignInClient {
    val options = GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
        .requestIdToken(context.getString(R.string.default_web_client_id))
        .requestEmail()
        .requestScopes(
            com.google.android.gms.common.api.Scope("https://www.googleapis.com/auth/gmail.modify"),
            com.google.android.gms.common.api.Scope("https://www.googleapis.com/auth/chat.messages"),
            com.google.android.gms.common.api.Scope("https://www.googleapis.com/auth/tasks"),
            com.google.android.gms.common.api.Scope("https://www.googleapis.com/auth/calendar")
        )
        .build()
    return GoogleSignIn.getClient(context, options)
}

private fun launchGoogleSignIn(
    context: Context,
    launcher: androidx.activity.result.ActivityResultLauncher<Intent>
) {
    val client = buildClient(context)
    launcher.launch(client.signInIntent)
}

private suspend fun requestAccessToken(context: Context, scopes: Array<String>): Result<String> =
    withContext(Dispatchers.IO) {
        runCatching {
            val account = getPrimaryGoogleAccount(context)
                ?: throw IllegalStateException("No Google account signed in")
            val scopeString = scopes.joinToString(" ") { "oauth2:$it" }
            GoogleAuthUtil.getToken(context, account, scopeString)
        }
    }

private fun getPrimaryGoogleAccount(context: Context): Account? {
    val manager = AccountManager.get(context)
    val accounts = manager.getAccountsByType("com.google")
    return accounts.firstOrNull()
}

private fun disconnectGoogle(context: Context) {
    runCatching {
        buildClient(context).signOut()
    }
}
