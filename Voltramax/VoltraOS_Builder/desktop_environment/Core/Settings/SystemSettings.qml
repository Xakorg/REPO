import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtGraphicalEffects 1.15

Item {
    id: settingsRoot
    anchors.fill: parent

    // UI State
    property string activePage: "display"
    property bool isKernelVaultMode: activePage === "kernel"
    property bool isXakAIPage: activePage === "xakai"
    property bool isAccessibilityPage: activePage === "accessibility"
    property bool isStoragePage: activePage === "storage"
    property bool isSystemInfoPage: activePage === "systeminfo"

    // --------------------------------------------------------------------
    // WORKING SETTINGS SEARCH
    // --------------------------------------------------------------------
    // A real index of every page and every control in this window. Typing
    // filters it live; Enter jumps to the first hit; a hitless query reports
    // that honestly instead of pretending to search.
    // --------------------------------------------------------------------
    property string lastSearchStatus: ""
    property var searchResults: []
    property bool searchActive: settingsSearch.focus && settingsSearch.text.length > 0

    function buildSearchIndex() {
        return [
            // ---- Display ----
            { page: "display", label: "Display", keywords: "display monitor screen resolution refresh hdr vsync vrr color space night mode brightness auto dim hardware mode stylus tv tablet" },
            { page: "display", label: "Hardware HDR (10-bit Color)", keywords: "hdr 10-bit color pipeline" },
            { page: "display", label: "Resolution", keywords: "resolution panel output size" },
            { page: "display", label: "Refresh Rate", keywords: "refresh rate hz vsync" },
            { page: "display", label: "Variable Refresh Rate (VRR)", keywords: "vrr freesync g-sync variable refresh" },
            { page: "display", label: "Night Mode", keywords: "night mode blue light warmth" },
            { page: "display", label: "Auto-Dim Display", keywords: "auto dim inactivity delay" },
            { page: "display", label: "Hardware Mode", keywords: "hardware mode normal stylus tv tablet" },

            // ---- Network ----
            { page: "network", label: "Network", keywords: "network wifi wireless mesh vpn firewall dns bandwidth ethernet lan" },
            { page: "network", label: "Wi-Fi", keywords: "wifi wireless scan networks ssid" },
            { page: "network", label: "VPN Connection", keywords: "vpn tunnel encrypted" },
            { page: "network", label: "Firewall Protection", keywords: "firewall packet filtering" },
            { page: "network", label: "Available Networks", keywords: "scan available networks list" },
            { page: "network", label: "DNS Primary / Secondary", keywords: "dns resolver nameserver" },
            { page: "network", label: "Bandwidth Limit", keywords: "bandwidth throttle limit" },

            // ---- Privacy ----
            { page: "privacy", label: "Privacy & Security", keywords: "privacy security mic camera encryption boot dashboard indexing" },
            { page: "privacy", label: "Microphone Off", keywords: "microphone mute mic input" },
            { page: "privacy", label: "Camera Off", keywords: "camera disable block" },
            { page: "privacy", label: "Disk Encryption", keywords: "disk encryption aes" },
            { page: "privacy", label: "Secure Boot", keywords: "secure boot integrity" },
            { page: "privacy", label: "Privacy Level", keywords: "privacy level enforcement" },

            // ---- Sound / Battery ----
            { page: "sound", label: "Sound", keywords: "sound volume mute audio test speaker output playing" },
            { page: "sound", label: "Test Sound", keywords: "test tone play sample audio" },
            { page: "battery", label: "Battery", keywords: "battery charging power runtime estimate percentage ac" },
            { page: "battery", label: "Battery Runtime Estimate", keywords: "battery runtime minutes prediction drain" },

            // ---- Keyboard ----
            { page: "keyboard", label: "Keyboard & Input", keywords: "keyboard touch stylus pressure palm rejection navigation modifier" },
            { page: "keyboard", label: "Keyboard Navigation Mode", keywords: "keyboard nav mode keyboard-only" },
            { page: "keyboard", label: "Touch Pressure Sensitivity", keywords: "pressure stylus touch" },
            { page: "keyboard", label: "Palm Rejection", keywords: "palm rejection stylus" },

            // ---- Account / Family / School / Work ----
            { page: "account", label: "Account & Xakteir", keywords: "account xakteir sign in user display name device name sync firebase" },
            { page: "account", label: "Family Sync", keywords: "family sync connect token status" },
            { page: "family", label: "Family Safety", keywords: "family safety screen time bedtime app approval parental pin restrictions child" },
            { page: "family", label: "Screen Time", keywords: "screen time remaining daily minutes" },
            { page: "family", label: "Bedtime", keywords: "bedtime start end" },
            { page: "family", label: "App Approval", keywords: "app approval required downloads" },
            { page: "school", label: "School Mode", keywords: "school role policy allowlist sites apps setup code student" },
            { page: "school", label: "School Allowlists", keywords: "site allowlist app allowlist" },
            { page: "work", label: "Work Mode", keywords: "work focus dnd quiet professional profile" },
            { page: "work", label: "Focus & Do Not Disturb", keywords: "focus do not disturb dnd game mode toasts" },

            // ---- Xak AI ----
            { page: "xakai", label: "Xak AI", keywords: "xak ai opal assistant response style voice indexing mic camera ecoai eco learning" },
            { page: "xakai", label: "Enable Xak AI", keywords: "xak enable opal" },
            { page: "xakai", label: "Response Style", keywords: "response style professional casual technical friendly" },
            { page: "xakai", label: "Eco-Friendly AI Knowledge Base", keywords: "eco ai learning sources sharing" },

            // ---- Appearance ----
            { page: "appearance", label: "Appearance", keywords: "appearance theme light dark accent color font size animation speed" },
            { page: "appearance", label: "Theme Mode", keywords: "theme light dark mode" },
            { page: "appearance", label: "Accent Color", keywords: "accent color" },
            { page: "appearance", label: "Font Size", keywords: "font size scaling text" },

            // ---- Accessibility ----
            { page: "accessibility", label: "Accessibility", keywords: "accessibility screen reader font smoothing dpi color blind touch contrast" },
            { page: "accessibility", label: "Screen Reader", keywords: "screen reader narrator tts" },
            { page: "accessibility", label: "Color Blind Type", keywords: "color blind protanopia deuteranopia tritanopia" },
            { page: "accessibility", label: "DPI Scaling", keywords: "dpi scale factor display" },

            // ---- Storage ----
            { page: "storage", label: "Storage", keywords: "storage disk memory ram usage cache swap io scheduler uptime" },
            { page: "storage", label: "Storage Used", keywords: "storage used total gb bar" },
            { page: "storage", label: "RAM Usage", keywords: "ram memory usage percent" },

            // ---- Login & Security ----
            { page: "login", label: "Login & Security", keywords: "login lock password pin biometric fingerprint credential auto-lock wake users guest" },
            { page: "login", label: "Password Requirement", keywords: "password required toggle" },
            { page: "login", label: "Lock Now", keywords: "lock now screen" },
            { page: "login", label: "Local Users", keywords: "local users guest sessions admin" },

            // ---- Updates ----
            { page: "updates", label: "Updates & Recovery", keywords: "updates snapshot backup rollback recovery restore settings" },
            { page: "updates", label: "Create Settings Snapshot", keywords: "snapshot backup create" },
            { page: "updates", label: "Roll Back Settings", keywords: "roll back rollback restore snapshot" },

            // ---- About ----
            { page: "about", label: "About", keywords: "about version build architecture store location developer options uptime" },
            { page: "about", label: "Developer Options", keywords: "developer options diagnostics store location" },

            // ---- Kernel ----
            { page: "kernel", label: "Vault Kernel Tuning", keywords: "kernel scheduler smt hyperthreading threading vault tuning" },

            // ---- Reset ----
            { page: "resets", label: "Reset", keywords: "reset factory wipe soft hard full vault restart defaults" },
            { page: "resets", label: "Soft Reset", keywords: "soft reset preferences keep files" },
            { page: "resets", label: "Hard Reset", keywords: "hard reset settings current session" },
            { page: "resets", label: "Full Reset", keywords: "full reset wipe vault everything" }
        ]
    }

    function runSearch(query) {
        var q = String(query).toLowerCase().trim()
        if (q.length === 0) {
            searchResults = []
            return
        }
        var terms = q.split(/\s+/)
        var hits = []
        var index = searchIndex
        if (index === null)
            index = buildSearchIndex()
        for (var i = 0; i < index.length; ++i) {
            var hay = (index[i].label + " " + index[i].keywords).toLowerCase()
            var allMatch = true
            for (var t = 0; t < terms.length; ++t)
                if (hay.indexOf(terms[t]) < 0) { allMatch = false; break }
            if (allMatch)
                hits.push(index[i])
        }
        searchResults = hits.slice(0, 12)
    }

    function commitSearch() {
        if (searchResults.length > 0) {
            activePage = searchResults[0].page
            lastSearchStatus = ""
        } else {
            lastSearchStatus = "no settings match \"" + settingsSearch.text + "\""
        }
    }

    onActivePageChanged: {
        lastSearchStatus = ""
        searchResults = []
    }

    onSearchActiveChanged: if (!searchActive) searchResults = []

    // --------------------------------------------------------------------
    // RESET CONFIRMATION - every destructive action lands here first.
    // kind: "soft" | "hard" | "full". The overlay names the exact effect
    // before anything runs.
    // --------------------------------------------------------------------
    property string pendingResetKind: ""

    function requestReset(kind) {
        resetResultNote = ""
        pendingResetKind = kind
    }

    function confirmReset() {
        var kind = pendingResetKind
        pendingResetKind = ""
        if (kind === "soft") {
            SettingsEngine.softFactoryReset()
            resetResultNote = "soft reset done - all settings restored to defaults"
        } else if (kind === "hard") {
            SettingsEngine.hardFactoryReset()
            resetResultNote = "hard reset done - settings defaults restored and reloaded"
        } else if (kind === "full") {
            SettingsEngine.fullFactoryReset()
            if (VoltraDaemon !== null && VoltraDaemon.vault !== null)
                VoltraDaemon.vault.wipeVault()
            resetResultNote = "full reset done - settings defaults restored and the vault wiped"
        }
    }

    property string resetResultNote: ""

    // Background Layer (Dynamically shifts for Vault Aesthetic)
    Rectangle {
        id: bg
        anchors.fill: parent
        color: isKernelVaultMode ? "#0F0F0F" : (isXakAIPage ? "#0A0515" : "#0A0D14")

        Behavior on color { ColorAnimation { duration: 400 } }

        // Vault Warning Stripes (Only visible in Kernel mode)
        Item {
            anchors.fill: parent
            opacity: isKernelVaultMode ? 0.1 : 0.0
            Behavior on opacity { NumberAnimation { duration: 400 } }

            Repeater {
                model: 20
                Rectangle {
                    y: index * 60
                    width: parent.width
                    height: 20
                    color: "#FFBD2E"
                    rotation: -10
                    transformOrigin: Item.Center
                }
            }
        }

        // Xak AI Purple Glow (For Xak AI page)
        Rectangle {
            visible: isXakAIPage
            anchors.fill: parent
            gradient: Gradient {
                GradientStop { position: 0.0; color: Qt.rgba(168/255, 85/255, 247/255, 0.05) }
                GradientStop { position: 1.0; color: Qt.rgba(59/255, 130/255, 246/255, 0.05) }
            }
            Behavior on opacity { NumberAnimation { duration: 500 } }
        }
    }

    // Top Search Bar
    Rectangle {
        id: searchHeader
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        height: 70
        color: isKernelVaultMode ? "#222222" : (isXakAIPage ? "#1A0A2E" : "#11FFFFFF")
        border.color: isKernelVaultMode ? "#FFBD2E" : (isXakAIPage ? "#a855f7" : "#22FFFFFF")
        border.width: 1

        Behavior on color { ColorAnimation { duration: 400 } }
        Behavior on border.color { ColorAnimation { duration: 400 } }

        RowLayout {
            anchors.fill: parent
            anchors.margins: 15
            spacing: 15

            Canvas {
                width: 24; height: 24
                onPaint: {
                    var ctx = getContext("2d")
                    ctx.clearRect(0,0,24,24)
                    ctx.fillStyle = "#888888"
                    ctx.beginPath(); ctx.arc(12,12,8,0,Math.PI*2); ctx.fill()
                    ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5
                    ctx.beginPath(); ctx.moveTo(16,16); ctx.lineTo(20,20); ctx.stroke()
                }
            }

            TextInput {
                id: settingsSearch
                Layout.fillWidth: true
                color: "white"
                font.pixelSize: 18
                font.family: "Syne"
                opacity: text.length > 0 ? 1.0 : 0.5
                clip: true
                onTextChanged: settingsRoot.runSearch(text)
                Keys.onReturnPressed: commitSearch()
                Keys.onEnterPressed: commitSearch()
                Keys.onEscapePressed: {
                    text = ""
                    focus = false
                }

                Text {
                    anchors.fill: parent
                    visible: settingsSearch.text.length === 0
                    text: "Search every settings page and control..."
                    color: "white"
                    font.pixelSize: 18
                    font.family: "Syne"
                }
            }

            Text {
                text: lastSearchStatus.length > 0 ? lastSearchStatus : activePage.toUpperCase()
                color: lastSearchStatus.length > 0 ? "#ffbd2e" : "#a0a0a0"
                font.pixelSize: 14
                font.family: "Inter"
            }
        }
    }

    // Live search results: click a hit to jump to its page; Enter takes the
    // first one. A hitless query reports honestly instead of pretending.
    Rectangle {
        id: searchResultsPanel
        visible: settingsRoot.searchActive && settingsSearch.text.length > 0
        anchors.top: searchHeader.bottom
        anchors.right: parent.right
        anchors.rightMargin: 40
        anchors.topMargin: 0
        width: 380
        height: Math.min(340, resultColumn.height + 24)
        z: 100
        color: "#111622"
        border.color: "#55444444"
        radius: 8

        ColumnLayout {
            id: resultColumn
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: 10
            spacing: 2

            Repeater {
                model: settingsRoot.searchResults

                delegate: Rectangle {
                    Layout.fillWidth: true
                    height: 36
                    radius: 4
                    color: searchHitArea.pressed ? "#33FFFFFF" : "transparent"

                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 8
                        anchors.rightMargin: 8

                        Text {
                            Layout.fillWidth: true
                            text: modelData.label
                            color: "white"
                            font.pixelSize: 14
                            elide: Text.ElideRight
                        }
                        Text {
                            text: modelData.page
                            color: "#00FFCC"
                            font.pixelSize: 12
                            font.capitalization: Font.AllUppercase
                        }
                    }

                    MouseArea {
                        id: searchHitArea
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            settingsRoot.activePage = modelData.page
                            settingsRoot.lastSearchStatus = ""
                        }
                    }
                }
            }

            Text {
                Layout.fillWidth: true
                visible: settingsRoot.searchResults.length === 0
                text: "No settings match \"" + settingsSearch.text + "\""
                color: "#aaaaaa"
                font.pixelSize: 13
            }
        }
    }

    // Reset confirmation overlay: states exactly what will happen and asks.
    Rectangle {
        id: resetOverlay
        visible: settingsRoot.pendingResetKind !== ""
        anchors.fill: parent
        z: 200
        color: "#A0000000"

        Rectangle {
            anchors.centerIn: parent
            width: 460
            height: 230
            radius: 12
            color: "#131826"
            border.color: settingsRoot.pendingResetKind === "full" ? "#FF5555"
                          : (settingsRoot.pendingResetKind === "hard" ? "#FFBD2E" : "#888888")
            border.width: 2

            ColumnLayout {
                anchors.fill: parent
                anchors.margins: 20
                spacing: 10

                Text {
                    text: settingsRoot.pendingResetKind === "soft"
                          ? "Confirm Soft Reset"
                          : settingsRoot.pendingResetKind === "hard"
                          ? "Confirm Hard Reset" : "Confirm Full Reset + Vault Wipe"
                    color: "white"
                    font.pixelSize: 18
                    font.bold: true
                }

                Text {
                    Layout.fillWidth: true
                    text: settingsRoot.pendingResetKind === "soft"
                          ? "Every persisted setting returns to its default. Files, accounts and the vault stay."
                          : settingsRoot.pendingResetKind === "hard"
                          ? "Settings defaults are restored and reloaded from disk. Files, accounts and the vault stay."
                          : "Settings defaults are restored AND every vault blob is destroyed. This cannot be undone."
                    color: "#aaaaaa"
                    font.pixelSize: 13
                    wrapMode: Text.WordWrap
                }

                Text {
                    visible: settingsRoot.resetResultNote.length > 0
                    text: settingsRoot.resetResultNote
                    color: "#00FFCC"
                    font.pixelSize: 12
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                }

                Item { Layout.fillHeight: true }

                RowLayout {
                    Layout.fillWidth: true

                    Item { Layout.fillWidth: true }

                    Rectangle {
                        width: 100; height: 36; radius: 8
                        color: "#222222"
                        Text { anchors.centerIn: parent; text: "Cancel"; color: "white"; font.pixelSize: 13 }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: settingsRoot.pendingResetKind = ""
                        }
                    }

                    Rectangle {
                        width: 140; height: 36; radius: 8
                        color: settingsRoot.pendingResetKind === "full" ? "#AA2233"
                               : (settingsRoot.pendingResetKind === "hard" ? "#554411" : "#333333")
                        Text {
                            anchors.centerIn: parent
                            text: settingsRoot.pendingResetKind === "full" ? "Wipe now"
                                  : (settingsRoot.pendingResetKind === "hard" ? "Hard reset" : "Soft reset")
                            color: "white"; font.pixelSize: 13; font.bold: true
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: settingsRoot.confirmReset()
                        }
                    }
                }
            }
        }
    }

    // Main Content Area Layout
    RowLayout {
        anchors.top: searchHeader.bottom
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        spacing: 0

        // --------------------------------------------------------------------
        // SIDEBAR NAVIGATION
        // --------------------------------------------------------------------
        Rectangle {
            id: sidebar
            Layout.preferredWidth: 250
            Layout.fillHeight: true
            color: isKernelVaultMode ? "#111111" : (isXakAIPage ? "#0D051A" : "#05FFFFFF")
            border.color: isKernelVaultMode ? "#FFBD2E" : (isXakAIPage ? "#a855f7" : "#22FFFFFF")
            border.width: 1

            Behavior on color { ColorAnimation { duration: 400 } }

            ColumnLayout {
                anchors.top: parent.top
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                anchors.topMargin: 10
                spacing: 0

                ScrollView {
                    id: sidebarScroll
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    contentWidth: availableWidth
                    clip: true

                    ColumnLayout {
                        width: sidebarScroll.width - 12
                        spacing: 2

                        SidebarButton { text: "Display"; isActive: activePage === "display"; onClicked: activePage = "display" }
                        SidebarButton { text: "Network"; isActive: activePage === "network"; onClicked: activePage = "network" }
                        SidebarButton { text: "Sound"; isActive: activePage === "sound"; onClicked: activePage = "sound" }
                        SidebarButton { text: "Battery"; isActive: activePage === "battery"; onClicked: activePage = "battery" }
                        SidebarButton { text: "Keyboard & Input"; isActive: activePage === "keyboard"; onClicked: activePage = "keyboard" }
                        SidebarButton { text: "Appearance"; isActive: activePage === "appearance"; onClicked: activePage = "appearance" }
                        SidebarButton { text: "Accessibility"; isActive: activePage === "accessibility"; onClicked: activePage = "accessibility" }

                        Item { Layout.preferredHeight: 14 }

                        SidebarButton { text: "Account & Xakteir"; isActive: activePage === "account"; onClicked: activePage = "account" }
                        SidebarButton { text: "Family Safety"; isActive: activePage === "family"; onClicked: activePage = "family" }
                        SidebarButton { text: "School Mode"; isActive: activePage === "school"; onClicked: activePage = "school" }
                        SidebarButton { text: "Work Mode"; isActive: activePage === "work"; onClicked: activePage = "work" }

                        Item { Layout.preferredHeight: 14 }

                        SidebarButton { text: "Privacy & Security"; isActive: activePage === "privacy"; onClicked: activePage = "privacy" }
                        SidebarButton { text: "Login & Security"; isActive: activePage === "login"; onClicked: activePage = "login" }
                        SidebarButton { text: "Xak AI"; isActive: activePage === "xakai"; onClicked: activePage = "xakai" }

                        Item { Layout.preferredHeight: 14 }

                        SidebarButton { text: "Storage"; isActive: activePage === "storage"; onClicked: activePage = "storage" }
                        SidebarButton { text: "Updates & Recovery"; isActive: activePage === "updates"; onClicked: activePage = "updates" }
                        SidebarButton { text: "About"; isActive: activePage === "about"; onClicked: activePage = "about" }
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    height: 1
                    color: isKernelVaultMode ? "#55FFBD2E" : "#22FFFFFF"
                }

                SidebarButton { text: "VAULT KERNEL TUNING"; isActive: activePage === "kernel"; isDanger: true; onClicked: activePage = "kernel" }
                SidebarButton { text: "System Info"; isActive: activePage === "systeminfo"; onClicked: activePage = "systeminfo" }
                SidebarButton { text: "Reset"; isActive: activePage === "resets"; isDanger: true; onClicked: activePage = "resets" }
            }
        }

        // --------------------------------------------------------------------
        // DYNAMIC PAGE LOADER
        // --------------------------------------------------------------------
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            ScrollView {
                anchors.fill: parent
                anchors.margins: 40
                contentWidth: availableWidth

                ColumnLayout {
                    width: parent.width
                    spacing: 30

                    // ==================== 1. DISPLAY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "display"
                        width: parent.width
                        spacing: 20

                        Text { text: "Display"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        SettingToggle {
                            title: "Hardware HDR (10-bit Color)"
                            description: "Apply a 10-bit color pipeline when the connected panel reports HDR support."
                            checked: SettingsEngine.hdrEnabled
                            onToggled: SettingsEngine.hdrEnabled = checked
                        }

                        SettingDropdown {
                            title: "Resolution"
                            description: "Panel output size."
                            currentValue: SettingsEngine.resolution
                            options: ["1920x1080", "2560x1440", "3840x2160", "5120x2880"]
                            onSelected: SettingsEngine.resolution = value
                        }

                        SettingDropdown {
                            title: "Refresh Rate"
                            description: "Lock the VSync interval."
                            currentValue: SettingsEngine.refreshRate + " Hz"
                            options: ["60 Hz", "120 Hz", "144 Hz", "240 Hz"]
                            onSelected: SettingsEngine.refreshRate = parseInt(value)
                        }

                        SettingToggle {
                            title: "HDR Auto-Detect"
                            description: "Automatically switch HDR based on content detection."
                            checked: SettingsEngine.hdrAutoDetect
                            onToggled: SettingsEngine.hdrAutoDetect = checked
                        }

                        SettingToggle {
                            title: "Variable Refresh Rate (VRR)"
                            description: "Enable FreeSync/G-Sync compatible VRR."
                            checked: SettingsEngine.vrrEnabled
                            onToggled: SettingsEngine.vrrEnabled = checked
                        }

                        SettingDropdown {
                            title: "Color Space"
                            description: "Select the output color space."
                            currentValue: SettingsEngine.colorSpace
                            options: ["sRGB", "Adobe RGB", "DCI-P3", "Rec. 2020"]
                            onSelected: SettingsEngine.colorSpace = value
                        }

                        SettingToggle {
                            title: "Night Mode"
                            description: "Reduce blue light emission during evening hours."
                            checked: SettingsEngine.nightModeEnabled
                            onToggled: SettingsEngine.nightModeEnabled = checked
                        }

                        SettingSlider {
                            title: "Night Mode Warmth"
                            description: "Adjust the warmth level of night mode."
                            value: SettingsEngine.nightModeWarmth
                            min: 0; max: 100
                            onChanged: SettingsEngine.nightModeWarmth = value
                        }

                        SettingToggle {
                            title: "Auto-Dim Display"
                            description: "Automatically dim the display after inactivity."
                            checked: SettingsEngine.autoDimDisplay
                            onToggled: SettingsEngine.autoDimDisplay = checked
                        }

                        SettingDropdown {
                            title: "Auto-Dim Delay"
                            description: "Time before display dims."
                            currentValue: SettingsEngine.autoDimDelay + " ms"
                            options: ["30000 ms", "60000 ms", "120000 ms", "300000 ms"]
                            onSelected: SettingsEngine.autoDimDelay = parseInt(value.replace(" ms",""))
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 1
                            color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
                        }

                        Text { text: "Hardware Mode Support"; color: "#a855f7"; font.pixelSize: 20; font.bold: true }

                        HardwareModeSelector {
                            currentMode: SettingsEngine.hardwareMode
                            onModeSelected: SettingsEngine.hardwareMode = value
                        }
                    }

                    // ==================== 2. NETWORK PAGE ====================
                    ColumnLayout {
                        visible: activePage === "network"
                        width: parent.width
                        spacing: 20

                        Text { text: "Network"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        SettingToggle {
                            title: "Wi-Fi"
                            description: "Powers the wireless radio and keeps the current network association."
                            checked: SettingsEngine.wifiEnabled
                            onToggled: SettingsEngine.wifiEnabled = checked
                        }

                        SettingToggle {
                            title: "Xakteir Global Mesh"
                            description: "Contribute 10% bandwidth to the decentralized OS mesh."
                            checked: SettingsEngine.xakteirMeshEnabled
                            onToggled: SettingsEngine.xakteirMeshEnabled = checked
                        }

                        SettingToggle {
                            title: "VPN Connection"
                            description: "Enable encrypted tunnel for all network traffic."
                            checked: SettingsEngine.vpnEnabled
                            onToggled: SettingsEngine.vpnEnabled = checked
                        }

                        SettingToggle {
                            title: "Firewall Protection"
                            description: "Enable kernel-level packet filtering."
                            checked: SettingsEngine.firewallEnabled
                            onToggled: SettingsEngine.firewallEnabled = checked
                        }

                        Rectangle {
                            id: netScanCard
                            Layout.fillWidth: true
                            height: 180
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            property var scanResults: []
                            property bool scanBusy: false
                            property var hardwareService: VoltraDaemon !== null ? VoltraDaemon.hardware : null

                            function runScan() {
                                if (hardwareService === null || hardwareService === undefined)
                                    return
                                scanBusy = true
                                var found = hardwareService.scanWifiNetworks()
                                scanBusy = false
                                scanResults = found
                            }

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                RowLayout {
                                    Text { text: "Available Networks"; color: "white"; font.bold: true; Layout.fillWidth: true }
                                    Text {
                                        text: netScanCard.scanBusy ? "scanning..." : "Scan"
                                        color: "#00FFCC"
                                        font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: netScanCard.runScan()
                                        }
                                    }
                                }

                                Text {
                                    text: {
                                        var hw = netScanCard.hardwareService
                                        if (hw === null || hw === undefined)
                                            return "no wireless readout available"
                                        var ssid = String(hw.wifiSsid)
                                        return ssid.length > 0
                                               ? "connected: " + ssid
                                               : "not associated with a network"
                                    }
                                    color: "#00FFCC"
                                    font.pixelSize: 14
                                }

                                Repeater {
                                    model: netScanCard.scanResults

                                    delegate: Text {
                                        text: "   " + modelData
                                        color: "#aaaaaa"
                                        font.pixelSize: 13
                                        elide: Text.ElideRight
                                    }
                                }

                                Text {
                                    visible: netScanCard.scanResults.length === 0
                                    text: netScanCard.scanBusy
                                          ? "scanning for networks..."
                                          : "no networks listed yet - press Scan to run a real wireless scan"
                                    color: "#888888"
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                    Layout.fillWidth: true
                                }
                            }
                        }

                        SettingDropdown {
                            title: "DNS Primary"
                            description: "Primary DNS resolver."
                            currentValue: SettingsEngine.dnsPrimary
                            options: ["1.1.1.1", "8.8.8.8", "9.9.9.9", "208.67.222.222"]
                            onSelected: SettingsEngine.dnsPrimary = value
                        }

                        SettingDropdown {
                            title: "DNS Secondary"
                            description: "Fallback DNS resolver."
                            currentValue: SettingsEngine.dnsSecondary
                            options: ["1.0.0.1", "8.8.4.4", "9.9.9.10", "208.67.220.220"]
                            onSelected: SettingsEngine.dnsSecondary = value
                        }

                        SettingSlider {
                            title: "Bandwidth Limit"
                            description: "Throttle network bandwidth (0 = unlimited)."
                            value: SettingsEngine.bandwidthLimit
                            min: 0; max: 1000
                            onChanged: SettingsEngine.bandwidthLimit = value
                        }

                        SettingToggle {
                            title: "Ethernet Auto-Negotiate"
                            description: "Automatically detect Ethernet speed."
                            checked: SettingsEngine.ethernetAutoNeg
                            onToggled: SettingsEngine.ethernetAutoNeg = checked
                        }
                    }

                    // ==================== 3. PRIVACY & SECURITY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "privacy"
                        width: parent.width
                        spacing: 20

                        Text { text: "Privacy & Security"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        Text {
                            text: "Protect your data with VoltraOS security features."
                            color: "#a0a0a0"
                            font.pixelSize: 14
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }

                        SettingToggle {
                            title: "Xak Opal Global Indexing"
                            description: "Allows the local AI to read your screen and VFS files to provide contextual help."
                            checked: SettingsEngine.opalIndexingEnabled
                            onToggled: SettingsEngine.opalIndexingEnabled = checked
                        }

                        SettingToggle {
                            title: "Microphone Off"
                            description: "Mute microphone input for every app and service."
                            checked: !SettingsEngine.micAccessEnabled
                            onToggled: SettingsEngine.micAccessEnabled = !checked
                        }

                        SettingToggle {
                            title: "Camera Off"
                            description: "Disable camera input for every app and service."
                            checked: !SettingsEngine.cameraAccessEnabled
                            onToggled: SettingsEngine.cameraAccessEnabled = !checked
                        }

                        SettingToggle {
                            title: "Disk Encryption (AES-256)"
                            description: "Encrypt all stored data with AES-256 hardware encryption."
                            checked: SettingsEngine.diskEncryptionEnabled
                            onToggled: SettingsEngine.diskEncryptionEnabled = checked
                        }

                        SettingToggle {
                            title: "Secure Boot"
                            description: "Verify kernel integrity at every boot."
                            checked: SettingsEngine.secureBootEnabled
                            onToggled: SettingsEngine.secureBootEnabled = checked
                        }

                        SettingToggle {
                            title: "App Privacy Dashboard"
                            description: "Show which apps access which system resources."
                            checked: SettingsEngine.privacyDashboardEnabled
                            onToggled: SettingsEngine.privacyDashboardEnabled = checked
                        }

                        SettingDropdown {
                            title: "Privacy Level"
                            description: "Set the overall privacy enforcement level."
                            currentValue: SettingsEngine.privacyLevel
                            options: ["Minimal", "Standard", "Strict", "Maximum"]
                            onSelected: SettingsEngine.privacyLevel = value
                        }
                    }

                    // ==================== 4. XAK AI SETTINGS PAGE ====================
                    ColumnLayout {
                        visible: activePage === "xakai"
                        width: parent.width
                        spacing: 20

                        Text { text: "Xak Opal AI Configuration"; color: "#a855f7"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "Configure the Xak AI engine behavior and learning parameters."
                            color: "#a0a0a0"
                            font.pixelSize: 14
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }

                        SettingToggle {
                            title: "Enable Xak AI"
                            description: "Activate the Xak Opal AI engine on your device."
                            checked: SettingsEngine.xakAIEnabled
                            onToggled: SettingsEngine.xakAIEnabled = checked
                        }

                        SettingToggle {
                            title: "Voice Output"
                            description: "Enable Xak AI to speak responses through the audio system."
                            checked: SettingsEngine.xakVoiceOutput
                            onToggled: SettingsEngine.xakVoiceOutput = checked
                        }

                        SettingDropdown {
                            title: "Response Style"
                            description: "Choose how Xak AI formats its responses."
                            currentValue: SettingsEngine.xakResponseStyle
                            options: ["Professional", "Casual", "Technical", "Friendly"]
                            onSelected: SettingsEngine.xakResponseStyle = value
                        }

                        SettingDropdown {
                            title: "Max Response Length"
                            description: "Maximum character length for AI responses."
                            currentValue: SettingsEngine.xakMaxResponseLength + " chars"
                            options: ["200 chars", "500 chars", "1000 chars", "Unlimited"]
                            onSelected: SettingsEngine.xakMaxResponseLength = parseInt(value)
                        }

                        SettingToggle {
                            title: "Opal Indexing"
                            description: "Index files and screen content for contextual understanding."
                            checked: SettingsEngine.opalIndexingEnabled
                            onToggled: SettingsEngine.opalIndexingEnabled = checked
                        }

                        SettingToggle {
                            title: "Microphone Access"
                            description: "Allow Xak AI to use the microphone for voice commands."
                            checked: SettingsEngine.micAccessEnabled
                            onToggled: SettingsEngine.micAccessEnabled = checked
                        }

                        SettingToggle {
                            title: "Camera Access"
                            description: "Allow Xak AI to use the camera for visual processing."
                            checked: SettingsEngine.cameraAccessEnabled
                            onToggled: SettingsEngine.cameraAccessEnabled = checked
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 120
                            color: "#1A0A2E"
                            radius: 8
                            border.color: "#a855f7"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                Text { text: "Eco-Friendly AI Knowledge Base"; color: "#a855f7"; font.bold: true; font.pixelSize: 18 }
                                Text { text: "The eco-friendly AI learns from Wikipedia-like sources and user-submitted links."; color: "#a0a0a0"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                                RowLayout {
                                    Text { text: "Source:"; color: "#888"; font.pixelSize: 12 }
                                    Text { text: SettingsEngine.ecoAISource; color: "#00FFCC"; font.pixelSize: 12 }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Sessions:"; color: "#888"; font.pixelSize: 12 }
                                    Text { text: SettingsEngine.ecoAISessions + ""; color: "#00FFCC"; font.pixelSize: 12 }
                                }
                            }
                        }

                        SettingToggle {
                            title: "Enable Eco-AI Learning"
                            description: "Allow the AI to learn from user-submitted links and sources."
                            checked: SettingsEngine.ecoAILearning
                            onToggled: SettingsEngine.ecoAILearning = checked
                        }

                        SettingToggle {
                            title: "Web Cache"
                            description: "Cache web pages for faster AI knowledge retrieval."
                            checked: SettingsEngine.ecoAIWebCache
                            onToggled: SettingsEngine.ecoAIWebCache = checked
                        }

                        SettingToggle {
                            title: "Share Knowledge Base"
                            description: "Share your AI learning data with the VoltraOS community."
                            checked: SettingsEngine.ecoAISharing
                            onToggled: SettingsEngine.ecoAISharing = checked
                        }

                        SettingDropdown {
                            title: "Learning Temperature"
                            description: "Control how creative or factual the AI responses are."
                            currentValue: SettingsEngine.ecoAITemperature
                            options: ["Low", "Medium", "High"]
                            onSelected: SettingsEngine.ecoAITemperature = value
                        }

                        SettingDropdown {
                            title: "Response Format"
                            description: "Format for AI-generated content."
                            currentValue: SettingsEngine.ecoAIResponseFormat
                            options: ["Text", "Bullet Points", "Summary"]
                            onSelected: SettingsEngine.ecoAIResponseFormat = value
                        }
                    }

                    // ==================== 5. ACCESSIBILITY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "accessibility"
                        width: parent.width
                        spacing: 20

                        Text { text: "Accessibility Options"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        SettingToggle {
                            title: "Large Font Size"
                            description: "Increase all text sizes by 20% for better readability."
                            checked: SettingsEngine.fontSizeLarge
                            onToggled: SettingsEngine.fontSizeLarge = checked
                        }

                        SettingToggle {
                            title: "Screen Reader"
                            description: "Enable text-to-speech narration of on-screen elements."
                            checked: SettingsEngine.screenReaderEnabled
                            onToggled: SettingsEngine.screenReaderEnabled = checked
                        }

                        SettingToggle {
                            title: "Keyboard Navigation Mode"
                            description: "Enable full keyboard navigation without mouse dependency."
                            checked: SettingsEngine.keyboardNavMode
                            onToggled: SettingsEngine.keyboardNavMode = checked
                        }

                        SettingSlider {
                            title: "Animation Speed"
                            description: "Control the speed of all UI animations."
                            value: SettingsEngine.animationSpeed
                            min: 0.0; max: 3.0
                            onChanged: SettingsEngine.animationSpeed = value
                        }

                        SettingToggle {
                            title: "Font Smoothing"
                            description: "Enable sub-pixel font rendering for clearer text."
                            checked: SettingsEngine.fontSmoothing
                            onToggled: SettingsEngine.fontSmoothing = checked
                        }

                        SettingToggle {
                            title: "DPI Scaling"
                            description: "Automatically scale UI elements for high-DPI displays."
                            checked: SettingsEngine.dpiScaling
                            onToggled: SettingsEngine.dpiScaling = checked
                        }

                        SettingSlider {
                            title: "DPI Scale Factor"
                            description: "Manual DPI scaling multiplier."
                            value: SettingsEngine.dpiScaleFactor
                            min: 0.5; max: 3.0
                            onChanged: SettingsEngine.dpiScaleFactor = value
                        }

                        SettingToggle {
                            title: "Color Blind Mode"
                            description: "Apply color filters to assist color vision deficiencies."
                            checked: SettingsEngine.colorBlindMode
                            onToggled: SettingsEngine.colorBlindMode = checked
                        }

                        SettingDropdown {
                            title: "Color Blind Type"
                            description: "Select the color vision profile the system filters should accommodate."
                            currentValue: SettingsEngine.colorBlindType
                            options: ["none", "deuteranopia", "protanopia", "tritanopia"]
                            onSelected: SettingsEngine.colorBlindType = value
                        }

                        SettingToggle {
                            title: "Touch Pressure Sensitivity"
                            description: "Enable pressure-sensitive input for stylus and touch devices."
                            checked: SettingsEngine.touchPressureSensitive
                            onToggled: SettingsEngine.touchPressureSensitive = checked
                        }

                        SettingToggle {
                            title: "Palm Rejection"
                            description: "Ignore palm touches when using a stylus."
                            checked: SettingsEngine.palmRejectionEnabled
                            onToggled: SettingsEngine.palmRejectionEnabled = checked
                        }
                    }

                    // ==================== 6. STORAGE & MEMORY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "storage"
                        width: parent.width
                        spacing: 20

                        Text { text: "Storage & Memory Management"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        // Storage Overview (real readouts from the hardware
                        // metrics service running on the daemon)
                        Rectangle {
                            id: storageCard
                            Layout.fillWidth: true
                            height: 150
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            property double usedGB: VoltraDaemon !== null ? VoltraDaemon.storageUsed : 0
                            property double totalGB: VoltraDaemon !== null ? VoltraDaemon.storageTotal : 0

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 10

                                RowLayout {
                                    Text { text: "Storage Used:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text { text: Math.round(storageCard.usedGB * 10) / 10 + " GB"; color: "white"; font.pixelSize: 16; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text { text: Math.round(storageCard.totalGB * 10) / 10 + " GB Total"; color: "#a0a0a0"; font.pixelSize: 16 }
                                }

                                Rectangle {
                                    Layout.fillWidth: true
                                    height: 10
                                    radius: 5
                                    color: "#222222"

                                    Rectangle {
                                        width: {
                                            var total = VoltraDaemon !== null ? VoltraDaemon.storageTotal : 0
                                            var used = VoltraDaemon !== null ? VoltraDaemon.storageUsed : 0
                                            return total > 0 ? (used / total) * parent.width : 0
                                        }
                                        height: parent.height
                                        radius: 5
                                        gradient: Gradient {
                                            GradientStop { position: 0.0; color: "#00FFCC" }
                                            GradientStop { position: 1.0; color: "#00AA88" }
                                        }
                                        Behavior on width { NumberAnimation { duration: 500 } }
                                    }
                                }

                                Text {
                                    text: {
                                        var total = VoltraDaemon !== null ? VoltraDaemon.storageTotal : 0
                                        var used = VoltraDaemon !== null ? VoltraDaemon.storageUsed : 0
                                        return total > 0 ? (used / total * 100).toFixed(1) + "% Used" : "storage readout unavailable"
                                    }
                                    color: "#a0a0a0"
                                    font.pixelSize: 14
                                }
                            }
                        }

                        // Memory Overview (real RAM + honest temperature readout)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 150
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 10

                                RowLayout {
                                    Text { text: "RAM Used:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text { text: VoltraDaemon !== null ? Math.round(VoltraDaemon.ramUsage) + "%" : ""; color: "white"; font.pixelSize: 16; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "CPU temp: " + (VoltraDaemon !== null ? VoltraDaemon.cpuTemp : "n/a"); color: "#a0a0a0"; font.pixelSize: 16 }
                                }

                                Rectangle {
                                    Layout.fillWidth: true
                                    height: 10
                                    radius: 5
                                    color: "#222222"

                                    Rectangle {
                                        width: (VoltraDaemon !== null ? VoltraDaemon.ramUsage : 0) / 100 * parent.width
                                        height: parent.height
                                        radius: 5
                                        gradient: Gradient {
                                            GradientStop { position: 0.0; color: "#3b82f6" }
                                            GradientStop { position: 1.0; color: "#1d4ed8" }
                                        }
                                        Behavior on width { NumberAnimation { duration: 500 } }
                                    }
                                }
                            }
                        }

                        // Uptime (real, measured by the daemon)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 80
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                Text { text: "System Uptime:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                Text {
                                    text: {
                                        var s = VoltraDaemon !== null ? VoltraDaemon.uptimeSeconds : 0
                                        return Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m"
                                    }
                                    color: "white"; font.pixelSize: 16
                                }
                                Item { Layout.fillWidth: true }
                                Text { text: "Scheduler: " + SettingsEngine.cpuScheduler; color: "#a0a0a0"; font.pixelSize: 12 }
                            }
                        }

                        SettingToggle {
                            title: "Clear Cache on Boot"
                            description: "Automatically clear temporary cache files on every system startup."
                            checked: SettingsEngine.clearCacheOnBoot
                            onToggled: SettingsEngine.clearCacheOnBoot = checked
                        }

                        SettingToggle {
                            title: "Compress Memory Pages"
                            description: "Compress inactive memory pages to free up RAM."
                            checked: SettingsEngine.compressMemory
                            onToggled: SettingsEngine.compressMemory = checked
                        }

                        SettingToggle {
                            title: "Swap File Optimization"
                            description: "Use optimized swap file management for better performance."
                            checked: SettingsEngine.swapOptimization
                            onToggled: SettingsEngine.swapOptimization = checked
                        }

                        SettingDropdown {
                            title: "I/O Scheduler Preference"
                            description: "Persisted scheduling profile for the storage pipeline. This build keeps the preference but does not swap schedulers at runtime."
                            currentValue: SettingsEngine.ioScheduler
                            options: ["system", "balanced", "throughput", "latency"]
                            onSelected: SettingsEngine.ioScheduler = value
                        }
                    }

                    // ==================== 7. SYSTEM INFO PAGE ====================
                    ColumnLayout {
                        visible: activePage === "systeminfo"
                        width: parent.width
                        spacing: 20

                        Text { text: "System Information"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        // System Overview Card (real readouts only)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 180
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 10

                                RowLayout {
                                    Text { text: "OS:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text { text: "VoltaOS"; color: "white"; font.pixelSize: 16; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Signed in as:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text {
                                        text: OOBE !== null && OOBE.displayName.length > 0
                                              ? OOBE.displayName : "local user"
                                        color: "#00FFCC"; font.pixelSize: 12
                                    }
                                }

                                RowLayout {
                                    Text { text: "Platform:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text { text: "x86_64 (host)"; color: "white"; font.pixelSize: 16 }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Build:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text { text: "Release 1.0.0"; color: "#a0a0a0"; font.pixelSize: 12 }
                                }

                                RowLayout {
                                    Text { text: "Uptime:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text {
                                        text: {
                                            var s = VoltraDaemon !== null ? VoltraDaemon.uptimeSeconds : 0
                                            return Math.floor(s / 86400) + "d " + Math.floor((s % 86400) / 3600) + "h"
                                        }
                                        color: "white"; font.pixelSize: 16
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Local users:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text { text: OOBE !== null ? OOBE.localUsers.length + "" : "0"; color: "white"; font.pixelSize: 16 }
                                }

                                RowLayout {
                                    Text { text: "Settings store:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text {
                                        text: SettingsEngine.storeLocation.length > 0
                                              ? SettingsEngine.storeLocation : "unavailable"
                                        color: "#8d8da8"; font.pixelSize: 11
                                        elide: Text.ElideRight
                                        Layout.fillWidth: true
                                    }
                                }
                            }
                        }

                        // Hardware readouts (real, live)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 170
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 8

                                Text { text: "Hardware (live readouts)"; color: "#a0a0a0"; font.bold: true; font.pixelSize: 14 }
                                Text {
                                    text: "CPU load: " + (VoltraDaemon !== null ? Math.round(VoltraDaemon.cpuUsage) : 0) + "%"
                                    color: "#d0d0d0"; font.pixelSize: 14
                                }
                                Text {
                                    text: "RAM in use: " + (VoltraDaemon !== null ? Math.round(VoltraDaemon.ramUsage) : 0) + "%"
                                    color: "#d0d0d0"; font.pixelSize: 14
                                }
                                Text {
                                    text: {
                                        if (VoltraDaemon === null)
                                            return "Storage: unavailable"
                                        var used = Math.round(VoltraDaemon.storageUsed * 10) / 10
                                        var total = Math.round(VoltraDaemon.storageTotal * 10) / 10
                                        return "Storage: " + used + " GB of " + total + " GB"
                                    }
                                    color: "#d0d0d0"; font.pixelSize: 14
                                }
                                Text {
                                    text: "Display: " + (VoltraDaemon !== null ? VoltraDaemon.displayResolution : "")
                                          + " @ " + (VoltraDaemon !== null ? VoltraDaemon.displayRefreshRate : 0) + " Hz"
                                    color: "#d0d0d0"; font.pixelSize: 14
                                }
                                Text {
                                    text: "Temperatures: n/a (no sensor readout wired on this build)"
                                    color: "#6b7280"; font.pixelSize: 13
                                }
                            }
                        }

                        // Active shell services (real status, live-bound)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 210
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                Text { text: "Active Shell Services"; color: "#a0a0a0"; font.bold: true; font.pixelSize: 14 }
                                Text {
                                    text: "metrics: sampling every second (network, battery)"
                                    color: "#00FFCC"; font.pixelSize: 13
                                }
                                Text {
                                    text: "hardware scan: " + (VoltraDaemon !== null && VoltraDaemon.hardware !== null ? "available" : "unavailable")
                                    color: VoltraDaemon !== null && VoltraDaemon.hardware !== null ? "#00FFCC" : "#ef4444"
                                    font.pixelSize: 13
                                }
                                Text {
                                    text: "weather: " + (VoltraDaemon !== null && VoltraDaemon.weather !== null ? VoltraDaemon.weather.status : "unavailable")
                                    color: "#00FFCC"; font.pixelSize: 13
                                }
                                Text {
                                    text: "sound engine: " + (VoltraDaemon !== null && VoltraDaemon.sound !== null ? "available" : "unavailable")
                                    color: "#00FFCC"; font.pixelSize: 13
                                }
                                Text {
                                    text: "secure vault: " + (VoltraDaemon !== null && VoltraDaemon.vault !== null ? "available" : "unavailable")
                                    color: "#00FFCC"; font.pixelSize: 13
                                }
                                Text {
                                    text: "Xak AI: " + (SettingsEngine.xakAIEnabled ? "enabled" : "disabled")
                                    color: "#8d8da8"; font.pixelSize: 13
                                }
                            }
                        }

                        // Linux Compatibility (persisted compatibility flags)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 120
                            color: "#0A1A0A"
                            radius: 8
                            border.color: "#00FF66"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                Text { text: "Linux Compatibility Flags"; color: "#00FF66"; font.bold: true; font.pixelSize: 18 }
                                Text { text: "Distro: " + SettingsEngine.linuxDistro; color: "#a0a0a0"; font.pixelSize: 14 }
                                Text { text: "Version: " + SettingsEngine.linuxVersion; color: "#a0a0a0"; font.pixelSize: 14 }
                                Text { text: "Package Manager: " + SettingsEngine.linuxPackageManager; color: "#a0a0a0"; font.pixelSize: 14 }
                            }
                        }
                    }

                    // ==================== 8. VAULT KERNEL TUNING ====================
                    ColumnLayout {
                        visible: activePage === "kernel"
                        width: parent.width
                        spacing: 20

                        Text { text: "VAULT KERNEL TUNING"; color: "#FFBD2E"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "WARNING: Modifying these parameters alters scheduler and platform behavior. System instability may occur."
                            color: "white"
                            font.pixelSize: 14
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }

                        SettingDropdown {
                            title: "CPU Scheduler Strategy"
                            description: "Determines the scheduler allocation strategy."
                            currentValue: SettingsEngine.cpuScheduler
                            options: ["power_save", "balanced", "voltra_performance", "realtime_raw"]
                            isDanger: true
                            onSelected: SettingsEngine.cpuScheduler = value
                        }

                        SettingToggle {
                            title: "SMT / HyperThreading"
                            description: "Toggle logical core execution. Disabling increases security but lowers parallel performance."
                            checked: SettingsEngine.hyperThreadingEnabled
                            isDanger: true
                            onToggled: SettingsEngine.hyperThreadingEnabled = checked
                        }

                        Item { Layout.preferredHeight: 30 }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#AAFF0000"
                            radius: 8
                            border.color: "#FF0000"

                            Text {
                                anchors.centerIn: parent
                                text: "OPEN RESET & RECOVERY"
                                color: "white"
                                font.pixelSize: 18
                                font.bold: true
                            }
                            MouseArea {
                                anchors.fill: parent
                                onClicked: activePage = "resets"
                            }
                        }

                        // Kernel state info (real persisted values)
                        Rectangle {
                            Layout.fillWidth: true
                            height: 80
                            color: "#111111"
                            radius: 8
                            border.color: "#FFBD2E"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                Text { text: "Scheduler:"; color: "#FFBD2E"; font.pixelSize: 16 }
                                Text { text: SettingsEngine.cpuScheduler; color: "white"; font.pixelSize: 16 }
                                Item { Layout.fillWidth: true }
                                Text { text: "I/O profile:"; color: "#FFBD2E"; font.pixelSize: 16 }
                                Text { text: SettingsEngine.ioScheduler; color: "white"; font.pixelSize: 16 }
                            }
                        }
                    }

                    // ==================== 9. ACCOUNT & XAKTEIR PAGE ====================
                    ColumnLayout {
                        visible: activePage === "account"
                        width: parent.width
                        spacing: 20

                        Text { text: "Account & Xakteir"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 130
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 8

                                RowLayout {
                                    Text { text: "Xakteir sign-in:"; color: "#a0a0a0"; font.pixelSize: 15 }
                                    Text {
                                        text: OOBE !== null
                                              ? (OOBE.isXakteirSignedIn ? OOBE.firebaseUser : "not signed in")
                                              : "unavailable"
                                        color: OOBE !== null && OOBE.isXakteirSignedIn ? "#00FFCC" : "#8d8da8"
                                        font.pixelSize: 15; font.bold: true
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Account type:"; color: "#a0a0a0"; font.pixelSize: 15 }
                                    Text { text: OOBE !== null ? OOBE.accountType : "?"; color: "white"; font.pixelSize: 15 }
                                }

                                RowLayout {
                                    Text { text: "Local session:"; color: "#a0a0a0"; font.pixelSize: 15 }
                                    Text {
                                        text: OOBE !== null && OOBE.displayName.length > 0
                                              ? OOBE.displayName : "local user"
                                        color: "white"; font.pixelSize: 15; font.bold: true
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Device name:"; color: "#a0a0a0"; font.pixelSize: 15 }
                                    Text { text: OOBE !== null ? OOBE.deviceName : "?"; color: "white"; font.pixelSize: 15 }
                                }

                                Text {
                                    text: "Screen time remaining: "
                                          + (OOBE !== null
                                             ? (OOBE.screenTimeRemaining >= 0
                                                ? Math.max(0, OOBE.screenTimeRemaining) + " minutes"
                                                : "unrestricted")
                                             : "?")
                                    color: "#8d8da8"; font.pixelSize: 13
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                Text { text: "Display name"; color: "white"; font.pixelSize: 14; Layout.preferredWidth: 110 }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 30
                                    radius: 4
                                    color: "#222222"
                                    border.color: accountNameInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: accountNameInput
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        color: "white"
                                        font.pixelSize: 13
                                        clip: true
                                        text: OOBE !== null ? OOBE.displayName : ""
                                        onEditingFinished: {
                                            if (OOBE !== null && text.trim().length > 0)
                                                OOBE.setDisplayName(text.trim())
                                        }
                                    }
                                }
                                Item { Layout.preferredWidth: 10 }
                                Text { text: "Device name"; color: "white"; font.pixelSize: 14; Layout.preferredWidth: 100 }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 30
                                    radius: 4
                                    color: "#222222"
                                    border.color: deviceNameInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: deviceNameInput
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        color: "white"
                                        font.pixelSize: 13
                                        clip: true
                                        text: OOBE !== null ? OOBE.deviceName : ""
                                        onEditingFinished: {
                                            if (OOBE !== null && text.trim().length > 0)
                                                OOBE.setDeviceName(text.trim())
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 90
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                spacing: 4

                                RowLayout {
                                    Text { text: "Family sync:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text { text: OOBE !== null ? OOBE.familySyncStatus : "?"; color: "#00FFCC"; font.pixelSize: 14; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text {
                                        text: "Sync now"
                                        color: "#00FFCC"
                                        font.pixelSize: 13
                                        font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (OOBE !== null) OOBE.familySyncNow()
                                        }
                                    }
                                }

                                RowLayout {
                                    Text {
                                        text: "Sign out of Xakteir"
                                        color: "#f87171"
                                        font.pixelSize: 13
                                        font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (OOBE !== null && OOBE.isXakteirSignedIn) OOBE.accountSignOut()
                                        }
                                    }
                                    Item { Layout.fillWidth: true }
                                }
                            }
                        }

                        SettingToggle {
                            title: "Enable Xak AI"
                            description: "Master switch for the assistant across this device."
                            checked: OOBE !== null ? OOBE.enableXakAI : SettingsEngine.xakAIEnabled
                            onToggled: { if (OOBE !== null) OOBE.setEnableXakAI(checked); else SettingsEngine.xakAIEnabled = checked }
                        }

                        SettingToggle {
                            title: "Telemetry"
                            description: "Share anonymised OS diagnostics."
                            checked: OOBE !== null ? OOBE.enableTelemetry : false
                            onToggled: if (OOBE !== null) OOBE.setTelemetry(checked)
                        }
                    }

                    // ==================== 10. SOUND PAGE ====================
                    ColumnLayout {
                        visible: activePage === "sound"
                        width: parent.width
                        spacing: 20

                        Text { text: "Sound"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "These controls drive the real audio engine backing the shell."
                            color: "#a0a0a0"
                            font.pixelSize: 14
                            Layout.fillWidth: true
                        }

                        SettingSlider {
                            title: "Output Volume"
                            description: "Master gain for the shell audio output."
                            value: VoltraDaemon !== null ? VoltraDaemon.sound.volume : 0
                            min: 0; max: 100
                            onChanged: if (VoltraDaemon !== null) { VoltraDaemon.sound.setVolume(Math.round(value)); if (VoltraDaemon.sound.isMuted() && value > 0) VoltraDaemon.sound.setMuted(false) }
                        }

                        SettingToggle {
                            title: "Mute"
                            description: "Silences all shell audio output until unmuted."
                            checked: VoltraDaemon !== null ? VoltraDaemon.sound.isMuted() : false
                            onToggled: if (VoltraDaemon !== null) VoltraDaemon.sound.setMuted(checked)
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 90
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                spacing: 6

                                RowLayout {
                                    Text {
                                        text: "Now playing: "
                                              + (VoltraDaemon !== null && VoltraDaemon.sound.currentTitle.length > 0
                                                 ? VoltraDaemon.sound.currentTitle : "nothing")
                                        color: "#a0a0a0"; font.pixelSize: 13; Layout.fillWidth: true
                                        elide: Text.ElideRight
                                    }
                                    Text {
                                        text: VoltraDaemon !== null && VoltraDaemon.sound.isPlaying ? "playing" : "idle"
                                        color: "#00FFCC"; font.pixelSize: 12
                                    }
                                }

                                RowLayout {
                                    Text {
                                        text: VoltraDaemon !== null && VoltraDaemon.sound.isPlaying ? "Pause" : "Resume"
                                        color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (VoltraDaemon !== null) VoltraDaemon.sound.togglePlayPause()
                                        }
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text {
                                        text: "Stop"
                                        color: "#f87171"; font.pixelSize: 13; font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (VoltraDaemon !== null) VoltraDaemon.sound.stop()
                                        }
                                    }
                                    Item { Layout.fillWidth: true }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 70
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                ColumnLayout {
                                    Text { text: "Test Output"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Text { text: "Plays a system notification sound if one exists on this machine."; color: "#aaaaaa"; font.pixelSize: 11; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                                }
                                Item { Layout.fillWidth: true }
                                Text {
                                    text: "Play test"
                                    color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: if (VoltraDaemon !== null) VoltraDaemon.sound.play("qrc:/assets/test.wav")
                                    }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                Text { text: "Play a media file"; color: "white"; font.pixelSize: 14; Layout.preferredWidth: 120 }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 30
                                    radius: 4
                                    color: "#222222"
                                    border.color: mediaPathInputSettings.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: mediaPathInputSettings
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        color: "white"
                                        font.pixelSize: 13
                                        clip: true
                                        Keys.onReturnPressed: playTypedHere()
                                        Keys.onEnterPressed: playTypedHere()
                                    }
                                    Text {
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        visible: mediaPathInputSettings.text.length === 0
                                        text: "path to a local audio/video file..."
                                        color: "#555555"
                                        font.pixelSize: 12
                                    }
                                }
                                Text {
                                    text: "Go"
                                    color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: playTypedHere()
                                    }
                                }
                            }

                            function playTypedHere() {
                                var p = mediaPathInputSettings.text.trim()
                                if (p.length > 0 && VoltraDaemon !== null)
                                    VoltraDaemon.sound.playMedia(p)
                            }
                        }
                    }

                    // ==================== 11. BATTERY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "battery"
                        width: parent.width
                        spacing: 20

                        Text { text: "Battery & Power"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 170
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 8

                                RowLayout {
                                    Text { text: "Charge:"; color: "#a0a0a0"; font.pixelSize: 16 }
                                    Text {
                                        text: VoltraDaemon !== null && VoltraDaemon.metrics !== null
                                              ? (VoltraDaemon.metrics.batteryPercent >= 0
                                                 ? VoltraDaemon.metrics.batteryPercent + "%" : "no battery")
                                              : "unavailable"
                                        color: "white"; font.pixelSize: 16; font.bold: true
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text {
                                        text: VoltraDaemon !== null && VoltraDaemon.metrics !== null
                                              ? (VoltraDaemon.metrics.batteryCharging ? "charging (AC)"
                                                 : (VoltraDaemon.metrics.onBatteryPower ? "on battery" : "on AC"))
                                              : "?"
                                        color: "#00FFCC"; font.pixelSize: 14
                                    }
                                    Item { Layout.fillWidth: true }
                                    Text {
                                        text: "Refresh"
                                        color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (VoltraDaemon !== null && VoltraDaemon.metrics !== null)
                                                           VoltraDaemon.metrics.refresh()
                                        }
                                    }
                                }

                                Rectangle {
                                    Layout.fillWidth: true
                                    height: 12
                                    radius: 6
                                    color: "#222222"

                                    Rectangle {
                                        width: Math.max(0, Math.min(100, VoltraDaemon !== null && VoltraDaemon.metrics !== null ? VoltraDaemon.metrics.batteryPercent : 0)) / 100 * parent.width
                                        height: parent.height
                                        radius: 6
                                        color: VoltraDaemon !== null && VoltraDaemon.metrics !== null && VoltraDaemon.metrics.batteryCharging ? "#22c55e" : "#f59e0b"
                                        Behavior on width { NumberAnimation { duration: 400 } }
                                    }
                                }

                                Text {
                                    text: {
                                        if (VoltraDaemon === null || VoltraDaemon.metrics === null)
                                            return "Runtime estimate: unavailable"
                                        var rt = VoltraDaemon.metrics.batteryRuntimeMinutes
                                        if (VoltraDaemon.metrics.batteryPercent < 0)
                                            return "Runtime estimate: this machine has no battery"
                                        if (VoltraDaemon.metrics.batteryCharging)
                                            return "Runtime estimate: built while charging"
                                        if (rt < 0)
                                            return "Runtime estimate: unknown - the shell is still measuring drain rate"
                                        return "Runtime estimate: " + rt + " minutes (measured from real drain)"
                                    }
                                    color: "#8d8da8"; font.pixelSize: 13
                                    wrapMode: Text.WordWrap; Layout.fillWidth: true
                                }

                                Text {
                                    text: VoltraDaemon !== null && VoltraDaemon.metrics !== null && VoltraDaemon.metrics.batteryPresent
                                          ? "Battery device present: yes"
                                          : "Battery device present: no"
                                    color: "#6b7280"; font.pixelSize: 12
                                }
                            }
                        }

                        SettingDropdown {
                            title: "Auto-Dim Delay"
                            description: "Time before the display dims on inactivity."
                            currentValue: SettingsEngine.autoDimDelay + " ms"
                            options: ["30000 ms", "60000 ms", "120000 ms", "300000 ms"]
                            onSelected: SettingsEngine.autoDimDelay = parseInt(value.replace(" ms",""))
                        }

                        SettingToggle {
                            title: "Auto-Dim Display"
                            description: "Dim the display automatically after inactivity."
                            checked: SettingsEngine.autoDimDisplay
                            onToggled: SettingsEngine.autoDimDisplay = checked
                        }
                    }

                    // ==================== 12. KEYBOARD & INPUT PAGE ====================
                    ColumnLayout {
                        visible: activePage === "keyboard"
                        width: parent.width
                        spacing: 20

                        Text { text: "Keyboard & Input"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        SettingToggle {
                            title: "Keyboard Navigation Mode"
                            description: "Navigate the entire shell without a pointer."
                            checked: SettingsEngine.keyboardNavMode
                            onToggled: SettingsEngine.keyboardNavMode = checked
                        }

                        SettingToggle {
                            title: "Touch Pressure Sensitivity"
                            description: "Use pressure data from digitizers and styluses."
                            checked: SettingsEngine.touchPressureSensitive
                            onToggled: SettingsEngine.touchPressureSensitive = checked
                        }

                        SettingToggle {
                            title: "Palm Rejection"
                            description: "Ignore palm contact while a stylus is in use."
                            checked: SettingsEngine.palmRejectionEnabled
                            onToggled: SettingsEngine.palmRejectionEnabled = checked
                        }

                        SettingToggle {
                            title: "DPI Scaling"
                            description: "Scale the interface for high-DPI displays."
                            checked: SettingsEngine.dpiScaling
                            onToggled: SettingsEngine.dpiScaling = checked
                        }

                        SettingSlider {
                            title: "DPI Scale Factor"
                            description: "Manual DPI multiplier."
                            value: SettingsEngine.dpiScaleFactor
                            min: 0.5; max: 3.0
                            onChanged: SettingsEngine.dpiScaleFactor = value
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 130
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                Text { text: "Shell Shortcuts"; color: "white"; font.bold: true; font.pixelSize: 14 }
                                Text { text: "Ctrl+Alt+N - Notification Centre"; color: "#d0d0d0"; font.pixelSize: 13 }
                                Text { text: "Ctrl+Alt+K - Control Centre"; color: "#d0d0d0"; font.pixelSize: 13 }
                                Text { text: "Ctrl+Alt+A - Live Activities"; color: "#d0d0d0"; font.pixelSize: 13 }
                                Text { text: "Ctrl+Alt+V - Secure Folder"; color: "#d0d0d0"; font.pixelSize: 13 }
                                Text { text: "Ctrl+T - Terminal   |   Ctrl+W - close window   |   Ctrl+L - lock"; color: "#8d8da8"; font.pixelSize: 12 }
                            }
                        }

                        SettingDropdown {
                            title: "Hardware Mode"
                            description: "Current device form-factor behaviour."
                            currentValue: SettingsEngine.hardwareMode
                            options: ["normal", "stylus", "tv", "tablet", "dualtablet"]
                            onSelected: SettingsEngine.hardwareMode = value
                        }
                    }

                    // ==================== 13. FAMILY SAFETY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "family"
                        width: parent.width
                        spacing: 20

                        Text { text: "Family Safety"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "Bound to the real family backend: profiles, screen-time and approvals."
                            color: "#a0a0a0"; font.pixelSize: 14; Layout.fillWidth: true
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 130
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                RowLayout {
                                    Text { text: "Child profile:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text { text: OOBE !== null && OOBE.childrenProfile.length > 0 ? OOBE.childrenProfile : "none"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Screen time today:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text {
                                        text: OOBE !== null
                                              ? (OOBE.screenTimeRemaining >= 0
                                                 ? Math.max(0, OOBE.screenTimeRemaining) + " min left"
                                                 : "unrestricted") : "?"
                                        color: "#00FFCC"; font.pixelSize: 14
                                    }
                                }

                                RowLayout {
                                    Text { text: "Family sync:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text { text: OOBE !== null ? OOBE.familySyncStatus : "?"; color: "#8d8da8"; font.pixelSize: 13 }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Setup code: " + (OOBE !== null ? OOBE.setupCodeStatus : "?"); color: "#8d8da8"; font.pixelSize: 12 }
                                }

                                Text {
                                    text: "Past-bedtime status: " + (OOBE !== null ? (OOBE.isBedtimeNow() ? "locked now" : "outside bedtime") : "?")
                                    color: "#8d8da8"; font.pixelSize: 12
                                }
                            }
                        }

                        SettingToggle {
                            title: "Website Restrictions"
                            description: "Restrict web content to the family allowlist."
                            checked: OOBE !== null ? OOBE.websiteRestrictions : false
                            onToggled: if (OOBE !== null) OOBE.setWebsiteRestrictions(checked)
                        }

                        SettingToggle {
                            title: "Require App Approval"
                            description: "App downloads need a family-holder approval."
                            checked: OOBE !== null ? OOBE.appApprovalRequired : false
                            onToggled: if (OOBE !== null) OOBE.setAppApprovalRequired(checked)
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                Text { text: "Daily screen time (min)"; color: "white"; font.pixelSize: 14; Layout.preferredWidth: 180 }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 30
                                    radius: 4
                                    color: "#222222"
                                    border.color: screenTimeMinInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: screenTimeMinInput
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        color: "white"
                                        font.pixelSize: 13
                                        clip: true
                                        inputMask: "99999"
                                        onEditingFinished: {
                                            if (OOBE !== null && parseInt(text) > 0)
                                                OOBE.setScreenTime(parseInt(text))
                                        }
                                    }
                                }
                            }
                        }

                        SettingToggle {
                            title: "Xak AI Child-Friendly Mode"
                            description: "Keep assistant answers age-appropriate."
                            checked: OOBE !== null ? OOBE.xakChildFriendly : false
                            onToggled: if (OOBE !== null) OOBE.setXakAiLimits(checked, OOBE.xakAiMinutes)
                        }

                        SettingSlider {
                            title: "Xak AI Daily Minutes"
                            description: "Assistant time budget per day for child profiles."
                            value: OOBE !== null ? OOBE.xakAiMinutes : 0
                            min: 0; max: 720
                            onChanged: if (OOBE !== null) OOBE.setXakAiLimits(OOBE.xakChildFriendly, Math.round(value))
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                ColumnLayout {
                                    Text { text: "Bedtime"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Text { text: "Current: " + (OOBE !== null ? OOBE.bedtimeStart + " - " + OOBE.bedtimeEnd : "?"); color: "#8d8da8"; font.pixelSize: 11 }
                                }
                                Item { Layout.fillWidth: true }
                                Text { text: "Start"; color: "#a0a0a0"; font.pixelSize: 12 }
                                Rectangle {
                                    Layout.preferredWidth: 60
                                    Layout.preferredHeight: 28
                                    radius: 4
                                    color: "#222222"
                                    border.color: bedtimeStartInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: bedtimeStartInput
                                        anchors.fill: parent
                                        anchors.margins: 5
                                        color: "white"; font.pixelSize: 13; clip: true
                                        inputMask: "99:99"
                                        text: OOBE !== null ? OOBE.bedtimeStart : ""
                                        onEditingFinished: {
                                            if (OOBE !== null && text.length === 5)
                                                OOBE.setBedtime(text, OOBE.bedtimeEnd)
                                        }
                                    }
                                }
                                Text { text: "End"; color: "#a0a0a0"; font.pixelSize: 12 }
                                Rectangle {
                                    Layout.preferredWidth: 60
                                    Layout.preferredHeight: 28
                                    radius: 4
                                    color: "#222222"
                                    border.color: bedtimeEndInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: bedtimeEndInput
                                        anchors.fill: parent
                                        anchors.margins: 5
                                        color: "white"; font.pixelSize: 13; clip: true
                                        inputMask: "99:99"
                                        text: OOBE !== null ? OOBE.bedtimeEnd : ""
                                        onEditingFinished: {
                                            if (OOBE !== null && text.length === 5)
                                                OOBE.setBedtime(OOBE.bedtimeStart, text)
                                        }
                                    }
                                }
                            }
                        }

                        SettingToggle {
                            title: "Parental PIN Set"
                            description: "Whether a parental PIN is currently configured (set it from Family Safety during setup)."
                            checked: OOBE !== null ? OOBE.parentalPinSet : false
                            onToggled: { }
                        }

                        SettingToggle {
                            title: "Game Hub Access"
                            description: "Allow the child profile to open the game hub."
                            checked: OOBE !== null ? OOBE.gameHubEnabled : false
                            onToggled: if (OOBE !== null) OOBE.setGameHubEnabled(checked)
                        }

                        SettingToggle {
                            title: "Lockout Mini-Games"
                            description: "Show tick-tack minigames on the lock screen when parental limits hit."
                            checked: OOBE !== null ? OOBE.lockoutMiniGames : false
                            onToggled: if (OOBE !== null) OOBE.setLockoutMiniGames(checked)
                        }
                    }

                    // ==================== 14. SCHOOL MODE PAGE ====================
                    ColumnLayout {
                        visible: activePage === "school"
                        width: parent.width
                        spacing: 20

                        Text { text: "School Mode"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        SettingDropdown {
                            title: "School Role"
                            description: "Device role in a school-managed profile (none, student, teacher, admin)."
                            currentValue: OOBE !== null ? OOBE.schoolRole : "?"
                            options: ["none", "student", "teacher", "admin"]
                            onSelected: if (OOBE !== null) OOBE.setSchoolRole(value)
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 90
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                spacing: 4

                                RowLayout {
                                    Text { text: "Policy status:"; color: "#a0a0a0"; font.pixelSize: 13 }
                                    Text { text: OOBE !== null ? OOBE.schoolPolicyStatus : "?"; color: "#00FFCC"; font.pixelSize: 13; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Setup code: " + (OOBE !== null ? OOBE.setupCodeStatus : "?"); color: "#8d8da8"; font.pixelSize: 12 }
                                }

                                Text {
                                    text: {
                                        if (OOBE === null)
                                            return ""
                                        var s = OOBE.siteAllowlist.length
                                        var a = OOBE.appAllowlist.length
                                        return "Allowed sites: " + s + "   Allowed apps: " + a
                                               + "   |   Generate a setup code with the school panel during enrollment"
                                    }
                                    color: "#8d8da8"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 90
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                ColumnLayout {
                                    Text { text: "Site Allowlist"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Text { text: "Add a URL the device may open in school role."; color: "#aaaaaa"; font.pixelSize: 11 }
                                }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 30
                                    radius: 4
                                    color: "#222222"
                                    border.color: siteAllowInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: siteAllowInput
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        color: "white"
                                        font.pixelSize: 13
                                        clip: true
                                        onEditingFinished: {
                                            if (OOBE !== null && text.trim().length > 0)
                                                OOBE.addAllowedSite(text.trim())
                                            text = ""
                                        }
                                    }
                                }
                                Text {
                                    text: "Add"
                                    color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            if (OOBE !== null && siteAllowInput.text.trim().length > 0) {
                                                OOBE.addAllowedSite(siteAllowInput.text.trim())
                                                siteAllowInput.text = ""
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 90
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                ColumnLayout {
                                    Text { text: "App Allowlist"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Text { text: "Add an app the device may run in school role."; color: "#aaaaaa"; font.pixelSize: 11 }
                                }
                                Rectangle {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 30
                                    radius: 4
                                    color: "#222222"
                                    border.color: appAllowInput.activeFocus ? "#00FFCC" : "#555555"
                                    TextInput {
                                        id: appAllowInput
                                        anchors.fill: parent
                                        anchors.margins: 6
                                        color: "white"
                                        font.pixelSize: 13
                                        clip: true
                                        onEditingFinished: {
                                            if (OOBE !== null && text.trim().length > 0)
                                                OOBE.addAllowedApp(text.trim())
                                            text = ""
                                        }
                                    }
                                }
                                Text {
                                    text: "Add"
                                    color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            if (OOBE !== null && appAllowInput.text.trim().length > 0) {
                                                OOBE.addAllowedApp(appAllowInput.text.trim())
                                                appAllowInput.text = ""
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        SettingToggle {
                            title: "Guest Sessions"
                            description: "Allow one-off guest sessions on this device."
                            checked: OOBE !== null ? OOBE.guestSessions : false
                            onToggled: if (OOBE !== null) OOBE.setGuestSessions(checked)
                        }
                    }

                    // ==================== 15. WORK MODE PAGE ====================
                    ColumnLayout {
                        visible: activePage === "work"
                        width: parent.width
                        spacing: 20

                        Text { text: "Work Mode"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "Work-shaped focus behaviour this build actually delivers. Managed device enrolment is Not supported on this build."
                            color: "#a0a0a0"; font.pixelSize: 14; wrapMode: Text.WordWrap; Layout.fillWidth: true
                        }

                        SettingToggle {
                            title: "Focus Mode"
                            description: "Silences every non-critical toast while you work."
                            checked: SettingsEngine.focusModeEnabled
                            onToggled: SettingsEngine.focusModeEnabled = checked
                        }

                        SettingToggle {
                            title: "Do Not Disturb"
                            description: "Only critical alerts surface; scheduled windows are managed in the Notification Centre."
                            checked: SettingsEngine.doNotDisturbEnabled
                            onToggled: SettingsEngine.doNotDisturbEnabled = checked
                        }

                        SettingToggle {
                            title: "VPN"
                            description: "Route traffic through the configured VPN preference."
                            checked: SettingsEngine.vpnEnabled
                            onToggled: SettingsEngine.vpnEnabled = checked
                        }

                        SettingDropdown {
                            title: "CPU Scheduler Strategy"
                            description: "Power profile preference while working."
                            currentValue: SettingsEngine.cpuScheduler
                            options: ["power_save", "balanced", "voltra_performance", "realtime_raw"]
                            onSelected: SettingsEngine.cpuScheduler = value
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 70
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                Text {
                                    Layout.fillWidth: true
                                    text: "Work-profile telemetry and device policy enrolment are not implemented."
                                    color: "#8d8da8"; font.pixelSize: 12; wrapMode: Text.WordWrap
                                }
                                Text {
                                    text: "Not supported on this build"
                                    color: "#ffbd2e"; font.pixelSize: 12; font.bold: true
                                }
                            }
                        }
                    }

                    // ==================== 16. APPEARANCE PAGE ====================
                    ColumnLayout {
                        visible: activePage === "appearance"
                        width: parent.width
                        spacing: 20

                        Text { text: "Appearance"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        SettingDropdown {
                            title: "Theme Mode"
                            description: "Light or dark look across OOBE-style pages that support it."
                            currentValue: OOBE !== null ? OOBE.appearance : "dark"
                            options: ["dark", "light"]
                            onSelected: if (OOBE !== null) OOBE.setAppearance(value)
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12
                                Text { text: "Accent color"; color: "white"; font.pixelSize: 14; Layout.preferredWidth: 110 }
                                Repeater {
                                    model: ["#a855f7", "#00FFCC", "#3b82f6", "#f59e0b", "#ef4444", "#22c55e"]
                                    delegate: Rectangle {
                                        width: 34; height: 34; radius: 17
                                        color: modelData
                                        border.width: OOBE !== null && OOBE.accentColor === modelData ? 3 : 1
                                        border.color: "white"
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (OOBE !== null) OOBE.setAccentColor(modelData)
                                        }
                                    }
                                }
                                Item { Layout.fillWidth: true }
                            }
                        }

                        SettingSlider {
                            title: "Font Size"
                            description: "Interface text scale (100 = standard)."
                            value: OOBE !== null ? OOBE.fontSize : 100
                            min: 80; max: 150
                            onChanged: if (OOBE !== null) OOBE.setFontSize(Math.round(value))
                        }

                        SettingSlider {
                            title: "Animation Speed"
                            description: "Multiplier applied to shell animations."
                            value: OOBE !== null ? OOBE.animationSpeed : 1.0
                            min: 0.5; max: 3.0
                            onChanged: if (OOBE !== null) OOBE.setAnimationSpeed(value)
                        }

                        SettingToggle {
                            title: "Large Font Size"
                            description: "Boost all text sizes shell-wide (persisted preference)."
                            checked: SettingsEngine.fontSizeLarge
                            onToggled: SettingsEngine.fontSizeLarge = checked
                        }

                        SettingToggle {
                            title: "Font Smoothing"
                            description: "Sub-pixel rendering for clearer text."
                            checked: SettingsEngine.fontSmoothing
                            onToggled: SettingsEngine.fontSmoothing = checked
                        }

                        SettingToggle {
                            title: "Night Mode Bias"
                            description: "Start with the warm screen filter enabled."
                            checked: SettingsEngine.nightModeEnabled
                            onToggled: SettingsEngine.nightModeEnabled = checked
                        }
                    }

                    // ==================== 17. LOGIN & SECURITY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "login"
                        width: parent.width
                        spacing: 20

                        Text { text: "Login & Security"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 120
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                RowLayout {
                                    Text { text: "Lock state:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text { text: OOBE !== null && OOBE.screenLocked ? "locked" : "unlocked"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Item { Layout.fillWidth: true }
                                    Text {
                                        text: "Lock now"
                                        color: "#f87171"; font.pixelSize: 13; font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: if (OOBE !== null) OOBE.lockNow()
                                        }
                                    }
                                }

                                RowLayout {
                                    Text { text: "Credential:"; color: "#a0a0a0"; font.pixelSize: 14 }
                                    Text { text: OOBE !== null && OOBE.credentialKind.length > 0 ? OOBE.credentialKind : "none"; color: "#00FFCC"; font.pixelSize: 14 }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Attempts: " + (OOBE !== null ? OOBE.lockAttempts : 0); color: "#8d8da8"; font.pixelSize: 12 }
                                }

                                Text {
                                    text: "Security status: " + (OOBE !== null ? OOBE.securityStatus : "?")
                                    color: "#8d8da8"; font.pixelSize: 12
                                }
                            }
                        }

                        SettingToggle {
                            title: "Require Password"
                            description: "Demand a password/PIN at the lock screen."
                            checked: OOBE !== null ? OOBE.passwordRequired : false
                            onToggled: if (OOBE !== null) OOBE.togglePasswordRequirement(checked)
                        }

                        SettingToggle {
                            title: "Require Password On Wake"
                            description: "Demand credentials when waking from idle."
                            checked: OOBE !== null ? OOBE.requirePasswordOnWake : false
                            onToggled: if (OOBE !== null) OOBE.setRequirePasswordOnWake(checked)
                        }

                        SettingSlider {
                            title: "Auto-Lock Minutes"
                            description: "Idle time before the session locks itself."
                            value: OOBE !== null ? OOBE.autoLockMinutes : 5
                            min: 0; max: 60
                            onChanged: if (OOBE !== null) OOBE.setAutoLockMinutes(Math.round(value))
                        }

                        SettingToggle {
                            title: "Fingerprint Unlock"
                            description: "Allow biometric unlock where a reader exists."
                            checked: OOBE !== null ? OOBE.fingerprintUnlock : false
                            onToggled: if (OOBE !== null) OOBE.setFingerprintUnlock(checked)
                        }

                        SettingToggle {
                            title: "Disk Encryption"
                            description: "Protect stored data at rest."
                            checked: OOBE !== null ? OOBE.diskEncryption : SettingsEngine.diskEncryptionEnabled
                            onToggled: {
                                SettingsEngine.diskEncryptionEnabled = checked
                                if (OOBE !== null) OOBE.setDiskEncryption(checked)
                            }
                        }

                        SettingDropdown {
                            title: "Lid Close Action"
                            description: "What happens when the lid closes."
                            currentValue: OOBE !== null ? OOBE.lidCloseAction : "sleep"
                            options: ["lock", "sleep", "off"]
                            onSelected: if (OOBE !== null) OOBE.setLidCloseAction(value)
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 130
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                RowLayout {
                                    Text { text: "Local Users (" + (OOBE !== null ? OOBE.localUsers.length : 0) + ")"; color: "white"; font.bold: true; font.pixelSize: 14 }
                                    Item { Layout.fillWidth: true }
                                    Text { text: "Active: " + (OOBE !== null ? OOBE.activeUser : "?"); color: "#00FFCC"; font.pixelSize: 13 }
                                }

                                Repeater {
                                    model: OOBE !== null ? OOBE.localUsers : []

                                    delegate: Text {
                                        text: {
                                            var name = typeof modelData === "object" && modelData !== null ? String(modelData.name) : String(modelData)
                                            return "   - " + name
                                        }
                                        color: "#d0d0d0"; font.pixelSize: 13
                                    }
                                }

                                Text {
                                    text: "Biometric enrolment: " + (OOBE !== null ? OOBE.biometricStatus : "?")
                                    color: "#8d8da8"; font.pixelSize: 12
                                }
                            }
                        }
                    }

                    // ==================== 18. UPDATES & RECOVERY PAGE ====================
                    ColumnLayout {
                        visible: activePage === "updates"
                        width: parent.width
                        spacing: 20

                        property string snapshotCreateNote: "no snapshot action run this session"

                        Text { text: "Updates & Recovery"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "Settings snapshots are real copies of your persisted settings; rolling back restores them."
                            color: "#a0a0a0"; font.pixelSize: 14; wrapMode: Text.WordWrap; Layout.fillWidth: true
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 60
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                ColumnLayout {
                                    Text { text: "Create Settings Snapshot"; color: "white"; font.pixelSize: 14; font.bold: true }
                                    Text { text: "Writes settings_snapshot_N.ini under the settings store."; color: "#aaaaaa"; font.pixelSize: 11 }
                                }
                                Item { Layout.fillWidth: true }
                                Text {
                                    text: "Snapshot"
                                    color: "#00FFCC"; font.pixelSize: 13; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: {
                                            snapshotCreateNote = SettingsEngine.createSnapshot()
                                                       ? "snapshot written"
                                                       : "snapshot could not be written"
                                        }
                                    }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 90
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                Text {
                                    text: snapshotCreateNote
                                          + "  |  Existing snapshots: "
                                          + (SettingsEngine.listSnapshots().length > 0
                                             ? SettingsEngine.listSnapshots().join(", ")
                                             : "none")
                                    color: "#8d8da8"; font.pixelSize: 12
                                    elide: Text.ElideRight; Layout.fillWidth: true
                                }

                                RowLayout {
                                    Text {
                                        text: "Roll back to latest snapshot"
                                        color: "#f59e0b"; font.pixelSize: 13; font.bold: true
                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: {
                                                snapshotCreateNote = SettingsEngine.rollbackToSnapshot()
                                                     ? "rolled back to snapshot"
                                                     : "no snapshot available to roll back"
                                            }
                                        }
                                    }
                                    Item { Layout.fillWidth: true }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 70
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 12

                                Text {
                                    Layout.fillWidth: true
                                    text: "Full OS update channel and staged rollouts are not implemented."
                                    color: "#8d8da8"; font.pixelSize: 12; wrapMode: Text.WordWrap
                                }
                                Text {
                                    text: "Not supported on this build"
                                    color: "#ffbd2e"; font.pixelSize: 12; font.bold: true
                                }
                            }
                        }
                    }

                    // ==================== 19. ABOUT PAGE ====================
                    ColumnLayout {
                        visible: activePage === "about"
                        width: parent.width
                        spacing: 20

                        property string devKeyStatus: "no key reset this session"

                        Text { text: "About"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 160
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 8

                                Text { text: "VoltaOS"; color: "white"; font.pixelSize: 22; font.bold: true }
                                Text { text: "Release 1.0.0 - desktop shell (stage)"; color: "#a0a0a0"; font.pixelSize: 13 }
                                Text {
                                    text: "Session uptime: " + (function () {
                                        var s = VoltraDaemon !== null ? VoltraDaemon.uptimeSeconds : 0
                                        return Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m"
                                    })()
                                    color: "#a0a0a0"; font.pixelSize: 13
                                }
                                Text {
                                    text: "Settings store: "
                                          + (SettingsEngine.storeLocation.length > 0
                                             ? SettingsEngine.storeLocation : "unavailable")
                                    color: "#8d8da8"; font.pixelSize: 11
                                    elide: Text.ElideRight; Layout.fillWidth: true
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 110
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 15
                                spacing: 6

                                Text { text: "Developer Options"; color: "#a855f7"; font.bold: true; font.pixelSize: 16 }
                                Text { text: "Settings INI location (read-only): " + SettingsEngine.storeLocation; color: "#d0d0d0"; font.pixelSize: 12; elide: Text.ElideRight; Layout.fillWidth: true }
                                Text { text: "Reset one setting key to its default: type the persisted key name (e.g. display/resolution) and press Enter."; color: "#8d8da8"; font.pixelSize: 11; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                                RowLayout {
                                    Text { text: "Key:"; color: "#a0a0a0"; font.pixelSize: 12 }
                                    Rectangle {
                                        Layout.preferredWidth: 260
                                        Layout.preferredHeight: 26
                                        radius: 4
                                        color: "#222222"
                                        border.color: devKeyInput.activeFocus ? "#a855f7" : "#555555"
                                        TextInput {
                                            id: devKeyInput
                                            anchors.fill: parent
                                            anchors.margins: 5
                                            color: "white"
                                            font.pixelSize: 12
                                            clip: true
                                            Keys.onReturnPressed: {
                                                if (text.trim().length > 0) {
                                                    SettingsEngine.resetKey(text.trim())
                                                    devKeyStatus = "reset " + text.trim() + " to its default"
                                                    text = ""
                                                }
                                            }
                                        }
                                    }
                                    Text { text: devKeyStatus; color: "#8d8da8"; font.pixelSize: 11; Layout.fillWidth: true }
                                }
                            }
                        }
                    }

                    // ==================== 20. RESET PAGE ====================
                    ColumnLayout {
                        visible: activePage === "resets"
                        width: parent.width
                        spacing: 20

                        Text { text: "Reset"; color: "white"; font.pixelSize: 28; font.family: "Syne"; font.bold: true }
                        Text {
                            text: "Three real reset levels, each explained before it runs. Nothing happens until you confirm."
                            color: "#a0a0a0"; font.pixelSize: 14; wrapMode: Text.WordWrap; Layout.fillWidth: true
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 110
                            color: "#11FFFFFF"
                            radius: 8
                            border.color: "#33FFFFFF"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 15

                                ColumnLayout {
                                    Layout.fillWidth: true
                                    Text { text: "Soft Reset"; color: "white"; font.pixelSize: 16; font.bold: true }
                                    Text { text: "Restore every persisted setting to its default. Files, accounts and the vault are untouched."; color: "#aaaaaa"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                                }
                                Text {
                                    text: "Reset"
                                    color: "#f59e0b"; font.pixelSize: 14; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: settingsRoot.requestReset("soft")
                                    }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 110
                            color: "#11FFBD2E"
                            radius: 8
                            border.color: "#55FFBD2E"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 15

                                ColumnLayout {
                                    Layout.fillWidth: true
                                    Text { text: "Hard Reset"; color: "#FFBD2E"; font.pixelSize: 16; font.bold: true }
                                    Text { text: "Restore settings to defaults and drop the current in-memory config; the shell reloads values from disk."; color: "#aaaaaa"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                                }
                                Text {
                                    text: "Reset"
                                    color: "#FFBD2E"; font.pixelSize: 14; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: settingsRoot.requestReset("hard")
                                    }
                                }
                            }
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            height: 110
                            color: "#AAFF0000"
                            radius: 8
                            border.color: "#FF0000"

                            RowLayout {
                                anchors.fill: parent
                                anchors.margins: 15

                                ColumnLayout {
                                    Layout.fillWidth: true
                                    Text { text: "Full Reset"; color: "white"; font.pixelSize: 16; font.bold: true }
                                    Text { text: "Settings reset AND the Secure Vault is wiped clean. This cannot be undone."; color: "#ffcccc"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                                }
                                Text {
                                    text: "Wipe"
                                    color: "#ffffff"; font.pixelSize: 14; font.bold: true
                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: settingsRoot.requestReset("full")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // --------------------------------------------------------------------
    // REUSABLE COMPONENTS
    // --------------------------------------------------------------------
    component SidebarButton: Rectangle {
        property string text: ""
        property bool isActive: false
        property bool isDanger: false
        signal clicked()

        Layout.fillWidth: true
        height: 50
        color: isActive ? (isDanger ? "#55FFBD2E" : "#33FFFFFF") : "transparent"

        Text {
            anchors.verticalCenter: parent.verticalCenter
            anchors.left: parent.left
            anchors.leftMargin: 20
            text: parent.text
            color: parent.isDanger ? "#FFBD2E" : "white"
            font.pixelSize: 16
            font.bold: parent.isActive || parent.isDanger
        }

        MouseArea {
            anchors.fill: parent
            onClicked: parent.clicked()
        }
    }

    component SettingToggle: Rectangle {
        property string title: ""
        property string description: ""
        property bool checked: false
        property bool isDanger: false
        signal toggled(bool checked)

        Layout.fillWidth: true
        height: 80
        color: isDanger ? "#11FFBD2E" : "#11FFFFFF"
        radius: 8
        border.color: isDanger ? "#55FFBD2E" : "#33FFFFFF"

        RowLayout {
            anchors.fill: parent
            anchors.margins: 15

            ColumnLayout {
                Layout.fillWidth: true
                Text { text: parent.parent.title; color: parent.parent.isDanger ? "#FFBD2E" : "white"; font.pixelSize: 18; font.bold: true }
                Text { text: parent.parent.description; color: "#AAAAAA"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
            }

            Rectangle {
                width: 60; height: 30; radius: 15
                color: parent.parent.checked ? (parent.parent.isDanger ? "#FFBD2E" : "#00FFCC") : "#444"

                Rectangle {
                    width: 26; height: 26; radius: 13
                    anchors.verticalCenter: parent.verticalCenter
                    x: parent.parent.checked ? 32 : 2
                    color: "white"
                    Behavior on x { NumberAnimation { duration: 150 } }
                }

                MouseArea {
                    anchors.fill: parent
                    onClicked: parent.parent.toggled(!parent.parent.checked)
                }
            }
        }
    }

    component SettingDropdown: Rectangle {
        property string title: ""
        property string description: ""
        property string currentValue: ""
        property var options: []
        property bool isDanger: false
        signal selected(string value)

        Layout.fillWidth: true
        height: 80
        color: isDanger ? "#11FFBD2E" : "#11FFFFFF"
        radius: 8
        border.color: isDanger ? "#55FFBD2E" : "#33FFFFFF"

        RowLayout {
            anchors.fill: parent
            anchors.margins: 15

            ColumnLayout {
                Layout.fillWidth: true
                Text { text: parent.parent.title; color: parent.parent.isDanger ? "#FFBD2E" : "white"; font.pixelSize: 18; font.bold: true }
                Text { text: parent.parent.description; color: "#AAAAAA"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
            }

            Rectangle {
                Layout.preferredWidth: 200
                Layout.preferredHeight: 40
                color: "#222"
                radius: 4
                border.color: "#555"

                Text {
                    anchors.centerIn: parent
                    text: parent.parent.currentValue + "  ▼"
                    color: "white"
                    font.pixelSize: 14
                }

                MouseArea {
                    anchors.fill: parent
                    onClicked: {
                        var idx = parent.parent.options.indexOf(parent.parent.currentValue);
                        idx = (idx + 1) % parent.parent.options.length;
                        parent.parent.selected(parent.parent.options[idx]);
                    }
                }
            }
        }
    }

    component SettingSlider: Rectangle {
        property string title: ""
        property string description: ""
        property real value: 0.0
        property real min: 0.0
        property real max: 100.0
        signal changed(real value)

        Layout.fillWidth: true
        height: 80
        color: "#11FFFFFF"
        radius: 8
        border.color: "#33FFFFFF"

        RowLayout {
            anchors.fill: parent
            anchors.margins: 15

            ColumnLayout {
                Layout.fillWidth: true
                spacing: 5
                Text { text: parent.parent.title; color: "white"; font.pixelSize: 18; font.bold: true }
                Text { text: parent.parent.description; color: "#AAAAAA"; font.pixelSize: 12; wrapMode: Text.WordWrap; Layout.fillWidth: true }
            }

            ColumnLayout {
                spacing: 5
                Text { text: Math.round(parent.parent.value) + "%"; color: "#a855f7"; font.pixelSize: 16; font.bold: true }
                Slider {
                    from: parent.parent.min
                    to: parent.parent.max
                    value: parent.parent.value
                    onValueChanged: parent.parent.changed(value)
                }
            }
        }
    }

    component HardwareModeSelector: Rectangle {
        property string currentMode: "normal"
        signal modeSelected(string mode)

        Layout.fillWidth: true
        height: 120
        color: "#11FFFFFF"
        radius: 8
        border.color: "#33FFFFFF"

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 15
            spacing: 10

            Text { text: "Select Hardware Mode"; color: "white"; font.bold: true; font.pixelSize: 18 }

            RowLayout {
                spacing: 10
                Repeater {
                    model: ["Normal", "Stylus", "TV", "Tablet", "2-Tablet"]
                    delegate: Rectangle {
                        width: 100; height: 40; radius: 8
                        color: currentMode === modelData.toLowerCase() ? "#a855f7" : "#222"
                        Text {
                            text: modelData
                            anchors.centerIn: parent
                            color: "white"
                            font.pixelSize: 12
                            font.bold: currentMode === modelData.toLowerCase()
                        }
                        MouseArea {
                            anchors.fill: parent
                            onClicked: modeSelected(modelData.toLowerCase())
                        }
                    }
                }
            }

            Text { text: "Current: " + currentMode.toUpperCase(); color: "#a855f7"; font.pixelSize: 14 }
        }
    }
}
