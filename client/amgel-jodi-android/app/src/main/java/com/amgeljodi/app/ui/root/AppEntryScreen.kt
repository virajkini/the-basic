package com.amgeljodi.app.ui.root

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.dropWhile
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.material3.SheetValue
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.amgeljodi.app.bridge.WebViewBridge
import com.amgeljodi.app.ui.auth.LandingScreen
import com.amgeljodi.app.ui.auth.LoginErrorScreen
import com.amgeljodi.app.ui.auth.OtpScreen
import com.amgeljodi.app.ui.auth.PhoneEntryScreen
import com.amgeljodi.app.ui.main.MainScreen
import com.amgeljodi.app.util.Constants

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppEntryScreen(
    webViewBridge: WebViewBridge,
    deepLinkUrl: String?,
    viewModel: AppEntryViewModel = hiltViewModel()
) {
    val uiState by viewModel.uiState.collectAsState()
    val useDebugUrl by viewModel.useDebugUrl.collectAsState(initial = false)
    val webUrl = deepLinkUrl ?: uiState.postLoginUrl
    val context = LocalContext.current

    BackHandler(enabled = uiState.route == AppRoute.PhoneEntry || uiState.route == AppRoute.OtpEntry) {
        when (uiState.route) {
            AppRoute.OtpEntry -> viewModel.editPhoneNumber()
            AppRoute.PhoneEntry -> viewModel.goBackToLanding()
            else -> Unit
        }
    }

    BackHandler(enabled = uiState.route == AppRoute.WebView && uiState.webViewMode == WebViewMode.Public) {
        viewModel.closePublicWebView()
    }

    // The login sheet's steps (phone, OTP) are not separate screens: keying the animation by
    // screen keeps the landing page and its one sheet in place while the step changes.
    AnimatedContent(
        targetState = uiState.route.screen(),
        transitionSpec = { fadeIn() togetherWith fadeOut() },
        modifier = Modifier.fillMaxSize(),
        label = "app-entry"
    ) { screen ->
        when (screen) {
            AppRoute.Splash -> SplashLoadingScreen()
            AppRoute.BootstrapError -> LoginErrorScreen(
                title = "Couldn't restore your session",
                message = uiState.errorMessage ?: "Please try again.",
                actionLabel = "Try again",
                onAction = viewModel::bootstrap
            )
            AppRoute.Landing,
            AppRoute.PhoneEntry,
            AppRoute.OtpEntry -> Box(modifier = Modifier.fillMaxSize()) {
                LandingScreen(
                    onPrimaryAction = viewModel::openLogin,
                    message = uiState.infoMessage,
                    onLinkClick = { slug ->
                        when (slug) {
                            "login" -> viewModel.openLogin()
                            "about" -> viewModel.openPublicLink("https://www.amgeljodi.com/about")
                            "contact" -> viewModel.openPublicLink("https://www.amgeljodi.com/contact")
                            "privacy" -> viewModel.openPublicLink("https://www.amgeljodi.com/privacy")
                            "terms" -> viewModel.openPublicLink("https://www.amgeljodi.com/terms")
                            "child-safety" -> viewModel.openPublicLink("https://www.amgeljodi.com/child-safety")
                        }
                    }
                )

                if (Constants.Urls.ALLOW_TOGGLE) {
                    DebugUrlToggle(
                        useDebug = useDebugUrl,
                        onToggle = { viewModel.setDebugUrl(!useDebugUrl) },
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .statusBarsPadding()
                            .padding(top = 8.dp, end = 12.dp)
                    )
                }
            }
            AppRoute.WebView -> MainScreen(
                baseUrl = webUrl,
                webViewBridge = webViewBridge,
                onAuthLost = if (uiState.webViewMode == WebViewMode.Authenticated) viewModel::onWebAuthLost else null,
                onExitRequested = if (uiState.webViewMode == WebViewMode.Public) viewModel::closePublicWebView else null
            )
        }
    }

    if (uiState.route == AppRoute.PhoneEntry || uiState.route == AppRoute.OtpEntry) {
        LoginSheet(step = uiState.route, onDismiss = viewModel::goBackToLanding) { step ->
            when (step) {
                AppRoute.PhoneEntry -> PhoneEntryScreen(
                    countries = AppEntryViewModel.supportedCountries,
                    selectedCountry = uiState.selectedCountry,
                    phone = uiState.phone,
                    isLoading = uiState.isLoading,
                    errorMessage = uiState.errorMessage,
                    sheetMode = true,
                    onCountrySelected = viewModel::onCountrySelected,
                    onPhoneChanged = viewModel::onPhoneChanged,
                    onContinue = viewModel::sendOtp,
                    onGoogleSignIn = { viewModel.signInWithGoogle(context) }
                )

                AppRoute.OtpEntry -> OtpScreen(
                    country = uiState.selectedCountry,
                    phone = uiState.phone,
                    otp = uiState.otp,
                    resendCooldownSeconds = uiState.resendCooldownSeconds,
                    isLoading = uiState.isLoading,
                    errorMessage = uiState.errorMessage,
                    infoMessage = uiState.infoMessage,
                    sheetMode = true,
                    onOtpChanged = viewModel::onOtpChanged,
                    onVerify = viewModel::verifyOtp,
                    onResend = viewModel::resendOtp,
                    onChangeNumber = viewModel::editPhoneNumber
                )

                else -> Unit
            }
        }
    }

    AnimatedVisibility(
        visible = uiState.isLoading && uiState.route != AppRoute.WebView,
        enter = fadeIn(),
        exit = fadeOut()
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background.copy(alpha = 0.6f))
                .systemBarsPadding(),
            contentAlignment = Alignment.Center
        ) {
            CircularProgressIndicator(
                modifier = Modifier.padding(24.dp),
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}

@Composable
private fun DebugUrlToggle(
    useDebug: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier
) {
    val bgColor = if (useDebug) Color(0xFFFF6B35) else Color(0xFF6B7280)
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(20.dp))
            .background(bgColor.copy(alpha = 0.15f))
            .border(1.dp, bgColor.copy(alpha = 0.4f), RoundedCornerShape(20.dp))
            .clickable(onClick = onToggle)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = if (useDebug) "⚡ Local" else "🌐 Prod",
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            color = bgColor
        )
    }
}

@Composable
private fun SplashLoadingScreen() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .systemBarsPadding(),
        contentAlignment = Alignment.Center
    ) {
        CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
    }
}

/** Phone and OTP entry are steps of the login sheet shown over the landing screen. */
private fun AppRoute.screen(): AppRoute = when (this) {
    AppRoute.PhoneEntry, AppRoute.OtpEntry -> AppRoute.Landing
    else -> this
}

/**
 * One bottom sheet for the whole login (phone → OTP). The sheet stays open between steps, so
 * the keyboard never races a sheet that is still sliding up, and each opening gets a fresh
 * sheet state. If the sheet ends up hidden by any path (scrim tap while the keyboard is up,
 * swipe down), the app goes back to the landing state, so no invisible sheet is left blocking taps.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LoginSheet(
    step: AppRoute,
    onDismiss: () -> Unit,
    content: @Composable (AppRoute) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val latestOnDismiss by rememberUpdatedState(onDismiss)

    LaunchedEffect(sheetState) {
        snapshotFlow { sheetState.currentValue }
            .dropWhile { it == SheetValue.Hidden } // still opening
            .first { it == SheetValue.Hidden }
        latestOnDismiss()
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface
    ) {
        AnimatedContent(
            targetState = step,
            transitionSpec = {
                val forward = targetState == AppRoute.OtpEntry
                (slideInHorizontally { w -> if (forward) w / 3 else -w / 3 } + fadeIn()) togetherWith
                    (slideOutHorizontally { w -> if (forward) -w / 3 else w / 3 } + fadeOut())
            },
            label = "login-step"
        ) { current -> content(current) }
    }
}
