import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Qt5Compat.GraphicalEffects
import "SnapSlotLibrary.js" as SnapSlotLibrary

Window {
    id: desktop
    width: 1920
    height: 1080
    visible: true
    visibility: Window.FullScreen

    color: "transparent"

    // =========================================================================
    // CORE STATE MANAGEMENT
    // =========================================================================
    property bool isAppLauncherOpen: false
    property bool isXakAIOpen: false
    property bool isHardwareModeNormal: true
    property bool isHardwareModeStylus: false
    property bool isHardwareModeTV: false
    property bool isHardwareModeTablet: false
    property bool isHardwareModeDualTablet: false
    property string currentHardwareMode: "normal"
    property string wakeWord: "Hey Xak"
    property int xakAIState: 0 // 0=idle, 1=blue(listening), 2=purple(thinking), 3=yellow(responding)

    // =========================================================================
    // LIVE WEATHER (real WeatherService, never a local copy of the numbers)
    // =========================================================================
    // wallpaperType = WMO family + stage tints (night / golden hour derived
    // from the location's REAL sunrise/sunset); weatherType = raw family.
    readonly property var weatherService: VoltraDaemon.weather
    readonly property string activeWeatherType: weatherService !== null ? weatherService.wallpaperType : "cloud"
    readonly property string activeWeatherFamily: weatherService !== null ? weatherService.weatherType : "cloud"
    readonly property bool weatherReady: weatherService !== null
                                         && weatherService.status === "ok" && weatherService.fetched
    readonly property var selectedLocation: weatherService !== null
        ? ({ lat: weatherService.latitude, lon: weatherService.longitude, name: weatherService.locationName })
        : ({ lat: 0, lon: 0, name: "" })

    // Sky tints per wallpaper family - thunderstorm/fog/cloud get their own
    // palettes instead of falling through to the clear-day blue.
    readonly property color skyTop: {
        switch (activeWeatherType) {
        case "rain":          return "#0a1628"
        case "snow":          return "#1a2035"
        case "night":         return "#050510"
        case "sunset":        return "#1a0a20"
        case "thunderstorm":  return "#070a18"
        case "fog":           return "#151a24"
        case "cloud":         return "#0e1626"
        default:              return "#0a1a2e"   // clear day
        }
    }
    readonly property color skyBottom: {
        switch (activeWeatherType) {
        case "rain":          return "#1a2844"
        case "snow":          return "#253050"
        case "night":         return "#0a0a15"
        case "sunset":        return "#2a1030"
        case "thunderstorm":  return "#141a30"
        case "fog":           return "#232a36"
        case "cloud":         return "#16223a"
        default:              return "#102040"
        }
    }

    // =========================================================================
    // MOUSE PARALLAX (normalised pointer position, -1..1 per axis)
    // Stage components consume this through Translate transforms - anchors
    // are never moved by hand (the project's stage rule).
    // =========================================================================
    property real pointerNX: 0
    property real pointerNY: 0

    property int oobeCompleted: 1
    property bool soundEnabled: true
    property bool hapticEnabled: true
    property bool vpnEnabled: false
    property bool firewallEnabled: true
    property bool diskEncryptionEnabled: true
    // =========================================================================
    // TELEMETRY - bound straight to the daemon's real hardware sampling
    // (GetSystemTimes / GlobalMemoryStatusEx / GetDiskFreeSpaceEx /
    // GetTickCount64). Temps read "n/a": Windows has no supported API for
    // die temperature, so the value is honest rather than invented.
    // =========================================================================
    readonly property string cpuTemp: VoltraDaemon.cpuTemp
    readonly property string gpuTemp: VoltraDaemon.gpuTemp
    readonly property double cpuUsage: VoltraDaemon.cpuUsage
    readonly property double ramUsage: VoltraDaemon.ramUsage
    readonly property double storageUsed: VoltraDaemon.storageUsed
    readonly property double storageTotal: VoltraDaemon.storageTotal
    readonly property int uptimeSeconds: VoltraDaemon.uptimeSeconds
    property string kernelVersion: "VoltraOS 1.0.0 (Ring 0)"
    property bool xakAIEnabled: true
    property bool xakVoiceOutput: true
    property string xakResponseStyle: "professional"
    property int xakMaxResponseLength: 500
    property bool xakOpalIndexing: true
    property bool micAccessEnabled: true
    property bool cameraAccessEnabled: true
    readonly property string displayResolution: VoltraDaemon.displayResolution
    readonly property int displayRefreshRate: VoltraDaemon.displayRefreshRate
    property bool hdrEnabled: true
    property string cpuScheduler: "balanced"
    property bool hyperThreadingEnabled: true
    property bool xakteirMeshEnabled: true
    readonly property string wifiNetwork: VoltraDaemon.wifiNetwork
    property string ethernetStatus: "Connected"
    property string dnsPrimary: "1.1.1.1"
    property string dnsSecondary: "8.8.8.8"
    property int bandwidthLimit: 0 // 0 = unlimited
    property bool fontSizeLarge: false
    property int contrastMode: 0 // 0=normal, 1=high, 2=low
    property bool screenReaderEnabled: false
    property bool keyboardNavMode: false
    property double animationSpeed: 1.0
    property bool colorBlindMode: false
    property int colorBlindType: 0
    property bool fontSmoothing: true
    property bool dpiScaling: true
    property double dpiScaleFactor: 1.0
    property bool nightModeEnabled: true
    property bool autoDimDisplay: true
    property int autoDimDelay: 300000
    property bool touchPressureSensitive: true
    property bool palmRejectionEnabled: true
    property bool stylusButtonMode: false
    property int stylusMode: 0 // 0=pen, 1=eraser, 2=highlighter
    property bool stylusPressureCurve: true
    property bool stylusTiltSupport: true
    property bool stylusHover: true
    property bool foldSenseEnabled: true
    property int foldAngle: 90 // 90=normal, 270=stylus, 360=TV, 0=tablet, 45=dual
    property bool dualTabletMode: false
    property string dualTabletLeftUser: "User1"
    property string dualTabletRightUser: "Guest"
    property bool dualTabletSessionActive: false
    property bool gameBarEnabled: true
    property bool gameBarSteamEnabled: true
    property bool gameBarEpicEnabled: true
    property bool gameBarAutoDetect: true
    property bool gameBarOverlayVisible: false
    property string gameBarActiveGame: ""
    property int gameBarFrameRate: 60
    property bool gameBarRecordEnabled: false
    property bool gameBarStreamEnabled: false
    property bool gameBarScreenshotEnabled: true
    property bool linuxCompatibilityEnabled: true
    property bool linuxVisibleInStartMenu: false
    property bool linuxRootAccess: false
    property bool linuxPackageManager: "apt" // apt, pacman, yum
    property string linuxDesktopEnv: "none" // hidden
    property bool linuxKernelVisible: false
    property string linuxDistro: "VoltraLinux"
    property int linuxVersion: 1
    property bool ecoAIEnabled: true
    property string ecoAISource: "Wikipedia"
    property bool ecoAIUserLinks: true
    property int ecoAIMaxLinks: 50
    property bool ecoAIVerbose: true
    property bool ecoAIExplain: true
    property string ecoAITemperature: "medium" // low, medium, high
    property string ecoAIResponseFormat: "text" // text, bullet, summary
    property int ecoAIContextLength: 1024
    property bool ecoAIWebCache: true
    property string ecoAIWebsite: "https://ecoknowledge.voltraos.com"
    property bool ecoAIReadOnly: true
    property bool ecoAILearning: true
    property string ecoAILastLearned: ""
    property int ecoAISessions: 0
    property bool ecoAISharing: false
    property string ecoAICommunityVersion: "1.0.0"

    // =========================================================================
    // ANIMATED WEATHER BACKGROUND
    // =========================================================================
    Rectangle {
        id: weatherBackground
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0.0; color: desktop.skyTop }
            GradientStop { position: 1.0; color: desktop.skyBottom }
        }

        // Pointer tracking for the parallax stage. It sits at the bottom of
        // the wallpaper stack so panels and buttons above still get their
        // own clicks - this only observes where the mouse is.
        MouseArea {
            id: pointerTracker
            anchors.fill: parent
            hoverEnabled: true
            onPositionChanged: (mouse) => {
                desktop.pointerNX = (mouse.x / width - 0.5) * 2
                desktop.pointerNY = (mouse.y / height - 0.5) * 2
            }
        }

        // Live weather wallpaper engine: family, day/night, wind vector and
        // precipitation density are all real readings from WeatherService.
        WeatherLayer {
            id: weatherLayer
            anchors.fill: parent
            weatherType: desktop.activeWeatherFamily
            isDay: desktop.weatherService !== null ? desktop.weatherService.isDay : true
            windSpeed: desktop.weatherService !== null ? desktop.weatherService.windSpeed : 0
            windDirection: desktop.weatherService !== null ? desktop.weatherService.windDirection : 0
            precipitation: desktop.weatherService !== null ? desktop.weatherService.precipitation : -1
            location: desktop.selectedLocation
            parallaxX: -desktop.pointerNX * 8
            parallaxY: -desktop.pointerNY * 5
            opacity: 0.45
        }

        // Animated character overlay, parked bottom-left. Its mood comes
        // from the real WMO family; its posture leans on the real wind.
        AnimatedCharacter {
            id: animatedCharacter
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            anchors.leftMargin: 70
            anchors.bottomMargin: 30
            weatherType: desktop.activeWeatherFamily
            isDay: desktop.weatherService !== null ? desktop.weatherService.isDay : true
            windSpeed: desktop.weatherService !== null ? desktop.weatherService.windSpeed : 0
            windDirection: desktop.weatherService !== null ? desktop.weatherService.windDirection : 0
            parallaxX: desktop.pointerNX * 14
            parallaxY: desktop.pointerNY * 8
            visible: true
        }

        // Lightning in the wallpaper startles the companion.
        Connections {
            target: weatherLayer
            function onLightningStrike() {
                animatedCharacter.flinch()
            }
        }
    }

    // =========================================================================
    // CENTRE CLOCK - seconds arc, HH:MM, real date, weather + feels-like
    // =========================================================================
    CentreClock {
        id: centreClock
        anchors.centerIn: parent
        parallaxX: desktop.pointerNX * 22
        parallaxY: desktop.pointerNY * 12
        z: 1
    }

    // =========================================================================
    // APP LAUNCHER SIDEBAR (Left Side)
    // =========================================================================
    Rectangle {
        id: appLauncherSidebar
        width: 450
        height: parent.height
        x: isAppLauncherOpen ? 0 : -width
        color: Qt.rgba(10/255, 10/255, 15/255, 0.85)
        border.color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
        border.width: 1

        Behavior on x { NumberAnimation { duration: 350; easing.type: Easing.OutQuart } }

        // Search + recents models live here (QObject children of the
        // Rectangle - ids are file-global, so the delegates find them).
        ListModel { id: searchModel }
        ListModel { id: recentAppsModel }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 30
            spacing: 20

            // Search Bar
            TextField {
                Layout.fillWidth: true
                placeholderText: "Search apps, files, or web..."
                font.family: "Inter"
                font.pixelSize: 18
                color: "white"
                background: Rectangle {
                    color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
                    radius: 12
                    border.color: parent.activeFocus ? "#a855f7" : "transparent"
                }
                padding: 15
                onTextChanged: desktop.updateSearch(text)
            }

            // Search Results Dropdown - universal search over every app the
            // desktop can launch (see desktop.updateSearch).
            Rectangle {
                id: searchResults
                Layout.fillWidth: true
                height: 200
                color: Qt.rgba(15/255, 15/255, 25/255, 0.9)
                radius: 12
                border.color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
                visible: false
                clip: true

                ListView {
                    anchors.fill: parent
                    anchors.margins: 8
                    model: searchModel
                    clip: true
                    delegate: Rectangle {
                        width: ListView.view.width
                        height: 42
                        radius: 8
                        color: searchRowMouse.containsMouse ? Qt.rgba(255/255, 255/255, 255/255, 0.08) : "transparent"

                        Row {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.left: parent.left
                            anchors.leftMargin: 12
                            spacing: 12

                            Canvas {
                                width: 22; height: 22
                                anchors.verticalCenter: parent.verticalCenter
                                onPaint: {
                                    var ctx = getContext("2d")
                                    ctx.clearRect(0, 0, width, height)
                                    desktop.drawAppIcon(ctx, iconSource, iconColor, width, height)
                                }
                            }
                            Text {
                                text: name
                                anchors.verticalCenter: parent.verticalCenter
                                color: "white"
                                font.family: "DM Sans"
                                font.pixelSize: 15
                            }
                        }
                        Text {
                            anchors.right: parent.right
                            anchors.rightMargin: 12
                            anchors.verticalCenter: parent.verticalCenter
                            text: appType
                            color: "#6d7690"
                            font.family: "DM Sans"
                            font.pixelSize: 11
                        }
                        MouseArea {
                            id: searchRowMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            onClicked: {
                                desktop.launchApplication(launchFile, name, iconSource, iconColor)
                                searchResults.visible = false
                            }
                        }
                    }
                }
            }

            Text {
                text: "Pinned Apps"
                font.family: "Inter"
                font.pixelSize: 14
                font.weight: Font.Bold
                color: "#a0a0a0"
                Layout.topMargin: 20
            }

            // Grid of Pinned Apps
            GridLayout {
                columns: 4
                rowSpacing: 20
                columnSpacing: 20
                Layout.fillWidth: true

                Repeater {
                    model: ListModel {
                        id: appsModel
                        // launchFile = exact resource path (see Core/resources.qrc;
                        // aliases pin Apps/* to /Apps/<Dir>/<File>.qml).
                        ListElement { name: "Xakteir Drive"; iconSource: "file-disk"; iconColor: "#4285F4"; appType: "drive"; launchFile: "qrc:/Apps/Drive/XakteirDrive.qml" }
                        ListElement { name: "Install VoltraOS"; iconSource: "setup"; iconColor: "#FF0000"; appType: "installer"; launchFile: "qrc:/Apps/Installer/VoltraInstaller.qml" }
                        ListElement { name: "System Settings"; iconSource: "settings"; iconColor: "#888888"; appType: "settings"; launchFile: "qrc:/SystemSettings.qml" }
                        ListElement { name: "VoltMaster"; iconSource: "terminal"; iconColor: "#00FFCC"; appType: "files"; launchFile: "qrc:/Apps/Files/VoltMaster.qml" }
                        ListElement { name: "VoltraBrowser"; iconSource: "browser"; iconColor: "#4285F4"; appType: "browser"; launchFile: "qrc:/Apps/Browser/VoltraBrowser.qml" }
                        ListElement { name: "Terminal"; iconSource: "code"; iconColor: "#0F0"; appType: "terminal"; launchFile: "qrc:/Apps/Terminal/Terminal.qml" }
                        ListElement { name: "VoltTerm"; iconSource: "code"; iconColor: "#00FFCC"; appType: "terminal"; launchFile: "qrc:/Apps/Terminal/VoltTerm.qml" }
                        ListElement { name: "Xakteir Stream"; iconSource: "video"; iconColor: "#FF5F56"; appType: "stream"; launchFile: "qrc:/Apps/Stream/XakteirStream.qml" }
                        ListElement { name: "Files"; iconSource: "folder"; iconColor: "#eab308"; appType: "files"; launchFile: "qrc:/Apps/Files/VoltraFiles.qml" }
                        ListElement { name: "Mail"; iconSource: "mail"; iconColor: "#38bdf8"; appType: "mail"; launchFile: "qrc:/Apps/Mail/XakteirMail.qml" }
                        ListElement { name: "Store"; iconSource: "store"; iconColor: "#ec4899"; appType: "store"; launchFile: "qrc:/Apps/Store/VoltraStore.qml" }
                        ListElement { name: "XakChat"; iconSource: "chat"; iconColor: "#10b981"; appType: "chat"; launchFile: "qrc:/Apps/Chat/XakChat.qml" }
                        ListElement { name: "Xak AI"; iconSource: "ai"; iconColor: "#f59e0b"; appType: "ai"; launchFile: "qrc:/Apps/XakAI/XakPlayground.qml" }
                        ListElement { name: "Studio"; iconSource: "studio"; iconColor: "#ef4444"; appType: "studio"; launchFile: "qrc:/Apps/Store/VoltraStudio.qml" }
                        ListElement { name: "Weather"; iconSource: "weather"; iconColor: "#06b6d4"; appType: "weather"; launchFile: "qrc:/Apps/Weather/VoltraWeather.qml" }
                        ListElement { name: "Camera"; iconSource: "camera"; iconColor: "#8b5cf6"; appType: "camera"; launchFile: "qrc:/Apps/Weather/VoltraCamera.qml" }
                        ListElement { name: "Games"; iconSource: "games"; iconColor: "#a855f7"; appType: "games"; launchFile: "qrc:/Apps/Games/GameHub.qml" }
                    }

                    Rectangle {
                        width: 70; height: 70; radius: 20
                        color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                        border.color: appMouse.containsMouse ? iconColor : "transparent"
                        Behavior on color { ColorAnimation { duration: 150 } }

                        // Icon drawn with Canvas based on iconSource
                        Canvas {
                            width: 32; height: 32
                            anchors.centerIn: parent
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                desktop.drawAppIcon(ctx, iconSource, iconColor, width, height)
                            }
                        }

                        Text {
                            text: name.length > 6 ? name.substring(0, 6) : name
                            anchors.bottom: parent.bottom
                            anchors.horizontalCenter: parent.horizontalCenter
                            anchors.bottomMargin: 4
                            color: "white"
                            font.pixelSize: 8
                            font.family: "DM Sans"
                        }

                        MouseArea {
                            id: appMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            onClicked: {
                                desktop.launchApplication(launchFile, name, iconSource, iconColor)
                                isAppLauncherOpen = false
                            }
                        }
                    }
                }
            }

            // Recently Used Apps
            Text {
                text: "Recent"
                font.family: "Inter"
                font.pixelSize: 14
                font.weight: Font.Bold
                color: "#a0a0a0"
                Layout.topMargin: 25
            }

            GridLayout {
                columns: 4
                rowSpacing: 12
                columnSpacing: 12
                Layout.fillWidth: true
                Layout.preferredHeight: 80

                Repeater {
                    model: recentAppsModel
                    delegate: Rectangle {
                        width: 60; height: 60; radius: 15
                        color: Qt.rgba(255/255, 255/255, 255/255, 0.05)
                        border.color: recentMouse.containsMouse ? iconColor : Qt.rgba(255/255, 255/255, 255/255, 0.1)

                        Canvas {
                            width: 26; height: 26
                            anchors.centerIn: parent
                            anchors.verticalCenterOffset: -6
                            onPaint: {
                                var ctx = getContext("2d")
                                ctx.clearRect(0, 0, width, height)
                                desktop.drawAppIcon(ctx, iconSource, iconColor, width, height)
                            }
                        }
                        Text {
                            text: name.length > 7 ? name.substring(0, 7) : name
                            anchors.bottom: parent.bottom
                            anchors.horizontalCenter: parent.horizontalCenter
                            anchors.bottomMargin: 4
                            color: "#888888"
                            font.pixelSize: 7
                            font.family: "DM Sans"
                        }
                        MouseArea {
                            id: recentMouse
                            anchors.fill: parent
                            hoverEnabled: true
                            onClicked: {
                                desktop.launchApplication(launchFile, name, iconSource, iconColor)
                                isAppLauncherOpen = false
                            }
                        }
                    }
                }
            }

            // Bottom section
            Item { Layout.fillHeight: true }

            // System Status Bar
            Rectangle {
                width: parent.width
                height: 50
                color: Qt.rgba(0/255, 0/255, 0/255, 0.5)
                radius: 10

                RowLayout {
                    anchors.centerIn: parent
                    spacing: 15

                    Text { text: "CPU"; font.pixelSize: 10; font.bold: true; color: "#7c8aa5"; font.family: "DM Sans" }
                    Text { text: cpuUsage.toFixed(1) + "%"; color: "#a0a0a0"; font.pixelSize: 12 }
                    Text { text: "RAM"; font.pixelSize: 10; font.bold: true; color: "#7c8aa5"; font.family: "DM Sans" }
                    Text { text: ramUsage.toFixed(1) + "%"; color: "#a0a0a0"; font.pixelSize: 12 }
                    Text { text: "DISK"; font.pixelSize: 10; font.bold: true; color: "#7c8aa5"; font.family: "DM Sans" }
                    Text { text: storageUsed.toFixed(1) + "/" + storageTotal.toFixed(0) + "GB"; color: "#a0a0a0"; font.pixelSize: 12 }
                    Text { text: "TEMP"; font.pixelSize: 10; font.bold: true; color: "#7c8aa5"; font.family: "DM Sans" }
                    Text { text: cpuTemp; color: "#a0a0a0"; font.pixelSize: 12 }
                }
            }

            // User Profile
            RowLayout {
                spacing: 15
                Rectangle {
                    width: 50; height: 50; radius: 25
                    color: Qt.rgba(138/255, 43/255, 226/255, 0.8)
                    Canvas { width: 30; height: 30; anchors.centerIn: parent; onPaint: { var ctx = getContext("2d"); ctx.clearRect(0,0,30,30); ctx.fillStyle = "#a855f7"; ctx.beginPath(); ctx.arc(15,12,8,0,Math.PI*2); ctx.fill(); ctx.beginPath(); ctx.moveTo(15,22); ctx.lineTo(5,38); ctx.lineTo(25,38); ctx.closePath(); ctx.fill(); } }
                }
                ColumnLayout {
                    spacing: 2
                    Text { text: "Main User"; color: "white"; font.family: "Inter"; font.bold: true; font.pixelSize: 16 }
                    Text { text: "Online • " + currentHardwareMode.toUpperCase(); color: "#22c55e"; font.family: "Inter"; font.pixelSize: 12 }
                }
                Item { Layout.fillWidth: true }
                Text { text: "Power"; color: "#ef4444"; font.pixelSize: 13; font.bold: true; font.family: "DM Sans" }
            }
        }
    }

    // =========================================================================
    // BOTTOM-LEFT HOT CORNER
    // =========================================================================
    Rectangle {
        anchors.left: parent.left
        anchors.bottom: parent.bottom
        width: 10; height: 10
        color: "transparent"

        MouseArea {
            anchors.fill: parent
            anchors.margins: -50
            hoverEnabled: true
            onClicked: {
                isAppLauncherOpen = !isAppLauncherOpen
                if (isAppLauncherOpen) isXakAIOpen = false
            }
        }
    }

    // =========================================================================
    // BOTTOM-RIGHT HOT CORNER (Xak AI)
    // =========================================================================
    Rectangle {
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        width: 10; height: 10
        color: "transparent"

        MouseArea {
            anchors.fill: parent
            anchors.margins: -50
            hoverEnabled: true
            onClicked: {
                isXakAIOpen = !isXakAIOpen
                if (isXakAIOpen) isAppLauncherOpen = false
            }
        }
    }

    // =========================================================================
    // HARDWARE MODE INDICATOR (Top Center)
    // =========================================================================
    Rectangle {
        id: hardwareModeIndicator
        anchors.top: parent.top
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.topMargin: 15
        width: 200
        height: 30
        radius: 15
        color: Qt.rgba(10/255, 10/255, 20/255, 0.7)
        border.color: "#a855f7"
        border.width: 1
        visible: !isHardwareModeNormal

        Text {
            text: "MODE: " + currentHardwareMode.toUpperCase()
            color: "#a855f7"
            font.pixelSize: 12
            font.bold: true
            font.family: "Inter"
            anchors.centerIn: parent
        }
    }

    // =========================================================================
    // XAK AI YELLOW LINE with State Machine
    // =========================================================================
    Rectangle {
        id: xakTriggerLine
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        width: xakAIState === 0 ? 4 : (xakAIState === 1 ? 6 : (xakAIState === 2 ? 8 : 5))
        height: xakAIState === 0 ? 200 : (xakAIState === 1 ? 250 : (xakAIState === 2 ? 250 : 300))
        radius: 2
        color: {
            if (xakAIState === 0) return Qt.rgba(255/255, 215/255, 0/255, 0.5)
            if (xakAIState === 1) return "#0066FF" // Bright Blue - Listening
            if (xakAIState === 2) return "#a855f7" // Purple - Thinking
            if (xakAIState === 3) return "#FFD700" // Yellow - Responding
            return "#FFD700"
        }

        Behavior on color { ColorAnimation { duration: 500 } }
        Behavior on height { NumberAnimation { duration: 500; easing.type: Easing.OutBack } }
        Behavior on width { NumberAnimation { duration: 300 } }

        // Glow effect
        layer.enabled: true
        layer.effect: Glow {
            color: xakTriggerLine.color
            radius: 15
            samples: 16
            spread: 0.3
            visible: xakAIState > 0
        }

        MouseArea {
            id: xakLineMouse
            anchors.fill: parent
            anchors.margins: -20
            hoverEnabled: true
            onClicked: {
                if (xakAIState === 0) {
                    // Real command routing: what Xak answers comes from the
                    // daemon (weather, launch, kernel...), not a canned line.
                    var reply = VoltraDaemon.processXakCommand("status")
                    // Phase 1 - listening
                    xakAIState = 1
                    xakTriggerLine.color = "#0066FF"
                    xakTriggerLine.height = 250
                    xakAIStatus.text = "Listening... Say what you need"
                    xakAIStatus.opacity = 1
                    voiceIndicator.visible = true
                    xakFlowReply = reply
                    xakFlowPhase = 1
                    xakFlowTimer.interval = 2000
                    xakFlowTimer.start()
                }
            }
            onEntered: {
                if (xakAIState === 0) xakTriggerLine.color = Qt.rgba(255/255, 215/255, 0/255, 0.8)
            }
            onExited: {
                if (xakAIState === 0) xakTriggerLine.color = Qt.rgba(255/255, 215/255, 0/255, 0.5)
            }
        }
    }

    // -------------------------------------------------------------------------
    // Xak AI state machine (single reusable Timer - QML has no QTimer)
    // phases: 1 listening -> 2 thinking -> 3 responding -> 0 idle
    // -------------------------------------------------------------------------
    property int xakFlowPhase: 0
    property string xakFlowReply: ""

    Timer {
        id: xakFlowTimer
        repeat: false
        onTriggered: desktop.advanceXakFlow()
    }

    function advanceXakFlow() {
        if (xakFlowPhase === 1) {
            xakAIState = 2
            xakTriggerLine.color = "#a855f7"
            xakAIStatus.text = "Thinking..."
            xakFlowPhase = 2
            xakFlowTimer.interval = 2000
            xakFlowTimer.start()
        } else if (xakFlowPhase === 2) {
            xakAIState = 3
            xakTriggerLine.color = "#FFD700"
            xakTriggerLine.height = 300
            xakAIStatus.text = "Here is what I found..."
            xakResponseText.text = xakFlowReply
            xakResponseBubble.visible = true
            xakFlowPhase = 3
            xakFlowTimer.interval = 3000
            xakFlowTimer.start()
        } else {
            xakAIState = 0
            xakTriggerLine.height = 200
            xakAIStatus.opacity = 0
            voiceIndicator.visible = false
            xakFlowPhase = 0
        }
    }

    // Voice Indicator Ring
    Rectangle {
        id: voiceIndicator
        width: 60; height: 60
        radius: 30
        anchors.top: parent.top
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.topMargin: 60
        color: "transparent"
        border.color: "#0066FF"
        border.width: 2
        opacity: 0
        visible: false

        NumberAnimation on border.width { from: 2; to: 8; duration: 1000; loops: Animation.Infinite; easing.type: Easing.InOutQuad }
        NumberAnimation on opacity { from: 0; to: 1; duration: 500; loops: Animation.Infinite; easing.type: Easing.InOutQuad }

        // Microphone glyph drawn with Canvas (no emoji in UI code).
        Canvas {
            width: 26; height: 26
            anchors.centerIn: parent
            onPaint: {
                var ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)
                ctx.strokeStyle = "#4da3ff"
                ctx.fillStyle = "#4da3ff"
                ctx.lineWidth = 2
                ctx.lineCap = "round"
                // capsule
                ctx.beginPath()
                ctx.moveTo(13, 3)
                ctx.lineTo(13, 13)
                ctx.stroke()
                ctx.beginPath()
                ctx.arc(13, 9, 5, Math.PI, 0)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(8, 9)
                ctx.lineTo(8, 13)
                ctx.arc(13, 13, 5, Math.PI, 0, false)
                ctx.lineTo(18, 9)
                ctx.stroke()
                // stand
                ctx.beginPath()
                ctx.moveTo(13, 18)
                ctx.lineTo(13, 22)
                ctx.moveTo(8, 23)
                ctx.lineTo(18, 23)
                ctx.stroke()
            }
        }
    }

    // Xak AI Status Text
    Text {
        id: xakAIStatus
        anchors.top: parent.top
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.topMargin: 20
        text: ""
        font.family: "Inter"
        font.pixelSize: 18
        color: "#3b82f6"
        opacity: 0
        Behavior on opacity { NumberAnimation { duration: 300 } }
    }

    // =========================================================================
    // XAK AI SIDEBAR (Fullscreen when active)
    // =========================================================================
    Rectangle {
        id: xakAISidebar
        width: isXakAIOpen && isHardwareModeTV ? parent.width : 450
        height: parent.height
        x: isXakAIOpen ? (isHardwareModeTV ? 0 : parent.width - width) : parent.width
        color: Qt.rgba(15/255, 10/255, 25/255, 0.85)
        border.color: "#a855f7"
        border.width: 1

        Behavior on x { NumberAnimation { duration: 350; easing.type: Easing.OutQuart } }

        ColumnLayout {
            anchors.fill: parent
            anchors.margins: 30
            spacing: 20

            RowLayout {
                spacing: 15
                Canvas {
                    width: 32; height: 32
                    onPaint: {
                        var ctx = getContext("2d")
                        ctx.clearRect(0, 0, 32, 32)
                        ctx.fillStyle = "#a855f7"
                        ctx.beginPath(); ctx.arc(16, 16, 13, 0, Math.PI * 2); ctx.fill()
                        // Four-point spark drawn as a path (Xak's mark).
                        ctx.strokeStyle = "#ffffff"
                        ctx.lineWidth = 2
                        ctx.lineCap = "round"
                        ctx.beginPath()
                        ctx.moveTo(16, 8); ctx.lineTo(16, 24)
                        ctx.moveTo(8, 16); ctx.lineTo(24, 16)
                        ctx.moveTo(11, 11); ctx.lineTo(21, 21)
                        ctx.moveTo(21, 11); ctx.lineTo(11, 21)
                        ctx.stroke()
                    }
                }
                Text { text: "Xak Opal"; font.family: "Syne"; font.pixelSize: 28; font.weight: Font.Bold; color: "white" }
                Item { Layout.fillWidth: true }
                Text { text: xakAIState === 0 ? "Idle" : (xakAIState === 1 ? "Listening..." : (xakAIState === 2 ? "Thinking..." : "Responding...")); color: xakAIState === 0 ? "#666666" : "#a855f7"; font.pixelSize: 12 }
                Rectangle { width: 12; height: 12; radius: 6; color: xakAIState === 1 ? "#0066FF" : (xakAIState === 2 ? "#a855f7" : (xakAIState === 3 ? "#FFD700" : "#666666")); MouseArea { anchors.fill: parent; enabled: false } }
            }

            Rectangle { height: 1; Layout.fillWidth: true; color: Qt.rgba(255/255, 255/255, 255/255, 0.1) }

            // Chat History
            Item {
                Layout.fillWidth: true
                Layout.fillHeight: true

                ColumnLayout {
                    anchors.bottom: parent.bottom
                    spacing: 15

                    Rectangle {
                        id: userMessageBubble
                        visible: false
                        Layout.alignment: Qt.AlignRight
                        color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
                        radius: 15
                        padding: 15
                        Text { id: userMessageText; text: ""; color: "white"; font.family: "Inter" }
                    }

                    RowLayout {
                        id: xakResponseBubble
                        visible: false
                        Layout.alignment: Qt.AlignLeft
                        spacing: 10
                        Text { text: "Xak"; color: "#a855f7"; font.pixelSize: 11; font.bold: true; font.family: "DM Sans"; Layout.alignment: Qt.AlignTop }
                        Rectangle { color: "transparent" }
                        Text { id: xakResponseText; text: ""; color: "#d8b4fe"; font.family: "Inter"; wrapMode: Text.WordWrap; width: 300 }
                    }

                    // Quick Actions: 14 prompts with a highlighted random placeholder so the
                    // user can send immediately or edit the selection.
                    Rectangle {
                        id: quickActionsBar
                        Layout.fillWidth: true
                        Layout.preferredHeight: quickActionsFlow.implicitHeight + 24
                        color: Qt.rgba(0/255, 0/255, 0/255, 0.3)
                        radius: 10

                        property var actions: [
                            { label: "Image",     color: "#ec4899", prefix: "Generate an image of ",        samples: ["a sunset over a neon city", "a cozy cabin in snowy mountains", "a futuristic electric car", "a friendly robot reading a book", "an astronaut exploring a coral reef"] },
                            { label: "Summary",   color: "#38bdf8", prefix: "Summarise ",                  samples: ["this document in 5 bullet points", "the key points of my last meeting", "today's news about technology", "this article for a 10-year-old", "the main ideas in this text"] },
                            { label: "Fix",       color: "#f97316", prefix: "Fix this issue: ",            samples: ["my app crashes when I click Save", "Wi-Fi connects but has no internet", "my build fails with a missing header", "the UI layout breaks on small screens", "audio plays but the video is frozen"] },
                            { label: "Coach",     color: "#a855f7", prefix: "Coach me on ",                samples: ["improving my focus while studying", "writing clearer emails", "preparing for a job interview", "learning a new programming language", "giving a confident presentation"] },
                            { label: "Vision",    color: "#22d3ee", prefix: "Use screen vision to ",       samples: ["explain what is on my screen", "find the button I should click next", "help me understand this error message", "describe the layout of this app", "read the important text on screen"] },
                            { label: "File",      color: "#eab308", prefix: "Create a file that ",         samples: ["lists my tasks for this week", "is a simple project README", "contains a meeting agenda template", "tracks my monthly expenses", "is a starter HTML page"] },
                            { label: "Translate", color: "#34d399", prefix: "Translate to Spanish: ",      samples: ["Hello, how can I help you today?", "Please send me the latest update.", "Where is the nearest train station?", "Thank you for your time and support.", "I would like to schedule a meeting."] },
                            { label: "Analyse",   color: "#60a5fa", prefix: "Analyse ",                    samples: ["the pros and cons of this idea", "why this code might be slow", "the tone of this message", "this data and highlight trends", "what could be improved here"] },
                            { label: "Video",     color: "#f43f5e", prefix: "Generate a short video of ",  samples: ["waves crashing on a beach at dusk", "a paper airplane flying through clouds", "a time-lapse of a blooming flower", "a rocket launching into space", "rain falling on a city street"] },
                            { label: "3D",        color: "#818cf8", prefix: "Generate a 3D model of ",     samples: ["a low-poly tree", "a modern desk lamp", "a treasure chest", "a small spacecraft", "a stylized coffee mug"] },
                            { label: "Zip",       color: "#f59e0b", prefix: "Create a zip archive of ",    samples: ["my project folder", "these selected documents", "my photos from this week", "the build output files", "my notes and attachments"] },
                            { label: "Repair",    color: "#10b981", prefix: "Run self repair for ",        samples: ["network connectivity issues", "slow system performance", "app launch problems", "audio and microphone setup", "file indexing and search"] },
                            { label: "Search",    color: "#06b6d4", prefix: "Search the web for ",         samples: ["beginner Qt Quick tutorials", "healthy lunch ideas for work", "the weather forecast this weekend", "how to learn keyboard shortcuts", "recent open-source desktop tools"] },
                            { label: "Weather",   color: "#7dd3fc", prefix: "What is the weather like in ", samples: ["London right now?", "New York today?", "Tokyo this evening?", "Paris tomorrow?", "Sydney this week?"] }
                        ]

                        function applyQuickAction(action) {
                            var sample = action.samples[Math.floor(Math.random() * action.samples.length)]
                            var prompt = action.prefix + sample
                            xakInput.text = prompt
                            xakInput.forceActiveFocus()
                            xakInput.select(action.prefix.length, prompt.length)
                        }

                        Flow {
                            id: quickActionsFlow
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.top: parent.top
                            anchors.margins: 12
                            spacing: 8

                            Text {
                                text: "Quick Actions:"
                                color: "#888888"
                                font.pixelSize: 12
                                height: 28
                                verticalAlignment: Text.AlignVCenter
                            }

                            Repeater {
                                model: quickActionsBar.actions
                                delegate: Rectangle {
                                    required property var modelData
                                    height: 28
                                    radius: 14
                                    color: Qt.rgba(1, 1, 1, 0.06)
                                    border.color: Qt.rgba(1, 1, 1, 0.10)
                                    border.width: 1
                                    implicitWidth: actionLabel.implicitWidth + 22

                                    Text {
                                        id: actionLabel
                                        anchors.centerIn: parent
                                        text: modelData.label
                                        color: modelData.color
                                        font.pixelSize: 12
                                        font.bold: true
                                    }

                                    MouseArea {
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        hoverEnabled: true
                                        onEntered: parent.color = Qt.rgba(1, 1, 1, 0.11)
                                        onExited: parent.color = Qt.rgba(1, 1, 1, 0.06)
                                        onClicked: quickActionsBar.applyQuickAction(modelData)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Input Field
            TextField {
                id: xakInput
                Layout.fillWidth: true
                placeholderText: "Ask Xak anything... (or say 'Hey Xak')"
                font.family: "Inter"
                font.pixelSize: 16
                color: "white"
                background: Rectangle {
                    color: Qt.rgba(0/255, 0/255, 0/255, 0.5)
                    radius: 20
                    border.color: parent.activeFocus ? "#a855f7" : "transparent"
                }
                padding: 15

                onAccepted: {
                    if (xakInput.text.trim() === "") return
                    userMessageText.text = xakInput.text
                    userMessageBubble.visible = true
                    xakResponseText.text = VoltraDaemon.processXakCommand(xakInput.text)
                    xakResponseBubble.visible = true
                    xakInput.text = ""
                }
            }
        }
    }

    // =========================================================================
    // GLOBAL NOTIFICATIONS
    // =========================================================================
    Rectangle {
        id: globalNotification
        width: 320; height: 80
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 20
        y: isVisible ? 20 : -100
        opacity: isVisible ? 1 : 0
        property bool isVisible: false

        color: Qt.rgba(10/255, 10/255, 15/255, 0.9)
        radius: 12
        border.color: "#a855f7"

        Behavior on y { NumberAnimation { duration: 300; easing.type: Easing.OutBack } }
        Behavior on opacity { NumberAnimation { duration: 300 } }

        RowLayout {
            anchors.fill: parent
            anchors.margins: 15
            spacing: 15

            Canvas { width: 24; height: 24; onPaint: { var ctx = getContext("2d"); ctx.clearRect(0,0,24,24); ctx.fillStyle = "#00FFCC"; ctx.beginPath(); ctx.moveTo(4,12); ctx.lineTo(10,18); ctx.lineTo(20,6); ctx.stroke(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke(); } }
            ColumnLayout {
                spacing: 2
                Text { id: notifTitle; text: "Notification"; color: "white"; font.family: "Inter"; font.bold: true; font.pixelSize: 14 }
                Text { text: "System update available"; color: "#a0a0a0"; font.family: "Inter"; font.pixelSize: 12 }
            }
        }

        function showNotification(title, message) {
            if (title) notifTitle.text = title
            notifMessage.text = message
            isVisible = true
            hideTimer.start()
            // The notification centre's history gets the same real event.
            desktop.pushNotification(title !== undefined && title !== null ? title : "Notification",
                                     message)
        }

        Timer {
            id: hideTimer
            interval: 5000
            onTriggered: globalNotification.isVisible = false
        }
    }

    Text { id: notifMessage; visible: false; text: "" }

    // =========================================================================
    // VOLT SHELL WINDOW MANAGER
    // =========================================================================
    // The one real registry every window passes through. Alt+Tab, workspaces,
    // snap, picture-in-picture and z-order all read this state - there is no
    // second source of truth anywhere else in the shell.
    //
    // shellWindows holds the AppWindow frames only (Item-rooted apps). Their
    // array order IS the z-order (last = topmost). Own-frame QWindow apps are
    // tracked in openWindows and appear in Alt+Tab with their honest
    // "own frame" tag: the compositor cannot texture-capture them, so they
    // do not pretend to be shell thumbnails.
    // =========================================================================
    property var shellWindows: []
    property var focusedWindow: null
    property int activeWorkspace: 0
    // Shell-window z values are DERIVED from registry order (10 + position),
    // so they stay a bounded band below the overlay layer (overlays live
    // at z 56..70 and never lose to a raised window).
    property var pipSeats: []                 // PiP broker: seat order = arrival
    property string quickLookPath: ""
    property string quickLookName: ""
    property var notificationEntries: []      // {title, message, stamp}
    property var altTabEntries: []
    property var snapGhostFrame: null         // {x, y, width, height} at shell layer
    property bool draggingWindowPresent: false

    readonly property int shellSurfaceWidth: desktop.contentItem.width
    readonly property int shellSurfaceHeight: desktop.contentItem.height

    // ------------------------------------------------------------------
    // Registry plumbing
    // ------------------------------------------------------------------
    function reorderZ() {
        for (var i = 0; i < shellWindows.length; i++)
            shellWindows[i].z = 10 + i
    }

    function registerWindow(win) {
        var list = shellWindows.slice()
        for (var i = 0; i < list.length; i++) {
            if (list[i] === win)
                return
        }
        list.push(win)
        shellWindows = list
        reorderZ()
        applyWorkspaceVisibility(win)
        rebuildAltTabEntries()
    }

    function raiseWindow(win) {
        if (!win)
            return
        var list = shellWindows.slice()
        var idx = list.indexOf(win)
        if (idx >= 0) {
            list.splice(idx, 1)
            list.push(win)
        }
        shellWindows = list
        reorderZ()
        focusFocusedOnly(win)
        focusedWindow = win
        rebuildAltTabEntries()
    }

    function focusFocusedOnly(win) {
        for (var i = 0; i < shellWindows.length; i++)
            shellWindows[i].focused = (shellWindows[i] === win)
    }

    function windowOpened(win) {
        raiseWindow(win)
        bumpActivity()
    }

    function windowFocused(win) {
        raiseWindow(win)
    }

    function windowClosed(win) {
        var list = shellWindows.slice()
        var idx = list.indexOf(win)
        if (idx >= 0)
            list.splice(idx, 1)
        shellWindows = list

        // Free the broker seat if it had one.
        var seats = pipSeats.slice()
        var sIdx = seats.indexOf(win)
        if (sIdx >= 0) {
            seats.splice(sIdx, 1)
            pipSeats = seats
            // Numbers reallocate so the remaining tiles keep stacking right.
            for (var p = 0; p < seats.length; p++)
                seats[p].pipOrder = p
        }

        // Drop the launch record so relaunching works.
        for (var key in openWindows) {
            if (openWindows[key] === win) {
                delete openWindows[key]
                break
            }
        }

        if (focusedWindow === win) {
            focusedWindow = list.length > 0 ? list[list.length - 1] : null
            if (focusedWindow) {
                focusFocusedOnly(focusedWindow)
                focusedWindow.focused = true
            }
        }
        // The window object was created from createObject; free it for real.
        // (windowClosed also calls reorderZ - the closing window's z value
        // is both freed and reassigned in one sweep, keeping the band
        // bounded below the overlay layer.)
        reorderZ()
        Qt.callLater(win.destroy)
        rebuildAltTabEntries()
        bumpActivity()
    }

    function windowMinimized(win) {
        applyWorkspaceVisibility(win)
        rebuildAltTabEntries()
        bumpActivity()
    }

    function windowRestored(win) {
        applyWorkspaceVisibility(win)
        rebuildAltTabEntries()
        bumpActivity()
    }

    function shakeDidMinimize(appName) {
        pushNotification("Shake minimised", appName + " wobbled enough to park itself in the launcher")
        bumpActivity()
    }

    // ------------------------------------------------------------------
    // Workspaces (four, shared with WorkspacesPane + hotkeys)
    // ------------------------------------------------------------------
    function switchWorkspace(index) {
        if (index < 0 || index > 3 || index === activeWorkspace)
            return
        activeWorkspace = index
        for (var i = 0; i < shellWindows.length; i++)
            applyWorkspaceVisibility(shellWindows[i])
        rebuildAltTabEntries()
        bumpActivity()
    }

    function moveFocusedWindowToWorkspace(index) {
        if (focusedWindow && focusedWindow.minimized !== undefined
                && index >= 0 && index <= 3) {
            focusedWindow.moveToWorkspace(index)
            pushNotification("Workspace move",
                             focusedWindow.appName + " moved to workspace " + (index + 1))
        }
    }

    function workspaceForWindow(win) {
        applyWorkspaceVisibility(win)
    }

    function applyWorkspaceVisibility(win) {
        if (!win || win.closing)
            return
        // PiP keeps floating above every workspace by design (it is
        // OS-wide picture-in-picture, not a workspace member).
        var show = (win.workspaceIndex === activeWorkspace
                    || win.inPictureInPicture) && !win.minimized
        win.visible = show
    }

    // ------------------------------------------------------------------
    // Snap: geometry from the shared SnapSlotLibrary table (one source of
    // truth for the ghost preview, the panel thumbnails and real frames).
    // ------------------------------------------------------------------
    function snapGeometry(layoutId, slotIndex) {
        var slots = SnapSlotLibrary.slotRectsFor(String(layoutId))
        if (!slots || slotIndex < 0 || slotIndex >= slots.length)
            return null
        var r = slots[slotIndex]
        return { x: r.x * shellSurfaceWidth,
                 y: r.y * shellSurfaceHeight,
                 width: r.width * shellSurfaceWidth,
                 height: r.height * shellSurfaceHeight }
    }

    function maximizedFrame() {
        return { x: 0, y: 0, width: shellSurfaceWidth, height: shellSurfaceHeight }
    }

    function snapApplyWithZone(win, zone) {
        if (zone === "left")
            win.applySnapLayout("halves", 0)
        else if (zone === "right")
            win.applySnapLayout("halves", 1)
        else if (zone === "top")
            win.maximize()
    }

    function snapChooseFocused(layoutId, slotIndex) {
        hideSnapGhost()
        if (focusedWindow && focusedWindow.minimized !== undefined) {
            focusedWindow.applySnapLayout(layoutId, slotIndex)
            pushNotification("Snapped",
                             focusedWindow.appName + " took the " + layoutId + " layout")
        }
        if (snapLayoutsPanel.visible)
            snapLayoutsPanel.dismiss()
    }

    function snapGhostChanged(win, zone) {
        if (win !== null)
            draggingWindowPresent = true
        if (zone === "" || zone === undefined) {
            draggingWindowPresent = false
            if (snapLayoutsPanel.visible)
                snapLayoutsPanel.dismiss()
            return
        }
        var frame = null
        if (zone === "left")
            frame = snapGeometry("halves", 0)
        else if (zone === "right")
            frame = snapGeometry("halves", 1)
        else if (zone === "top")
            frame = maximizedFrame()
        snapGhostFrame = frame
        snapGhost.visible = frame !== null
    }

    function previewSnapGhost(layoutId, slotIndex) {
        var frame = snapGeometry(layoutId, slotIndex)
        snapGhostFrame = frame
        snapGhost.visible = frame !== null
    }

    function hideSnapGhost() {
        snapGhostFrame = null
        snapGhost.visible = false
        draggingWindowPresent = false
    }

    // ------------------------------------------------------------------
    // Picture-in-Picture broker (OS-wide, any shell window)
    // ------------------------------------------------------------------
    function toggleWindowPiP(win) {
        if (!win || win.inPictureInPicture === undefined)
            return
        if (!win.inPictureInPicture) {
            if (pipSeats.length >= 3) {
                pushNotification("Picture-in-picture",
                                 "the broker holds three tiles at most - restore one first")
                return
            }
            var seats = pipSeats.slice()
            seats.push(win)
            pipSeats = seats
            win.enterPictureInPicture(pipSeats.length - 1)
        } else {
            win.exitPictureInPicture()
        }
        bumpActivity()
    }

    function pipReleased(win) {
        var seats = pipSeats.slice()
        var idx = seats.indexOf(win)
        if (idx >= 0) {
            seats.splice(idx, 1)
            pipSeats = seats
            for (var p = 0; p < seats.length; p++)
                seats[p].pipOrder = p
        }
    }

    function pipGeometry(order) {
        var w = 360
        var h = 240
        var m = 26
        return { x: shellSurfaceWidth - m - w,
                 y: shellSurfaceHeight - m - h - order * (h + 14) - 130,
                 width: w, height: h }
    }

    // ------------------------------------------------------------------
    // Alt+Tab: real entries from the live registry
    // ------------------------------------------------------------------
    function rebuildAltTabEntries() {
        var list = []
        var i
        // Shell windows, topmost first (matches the registry z-order).
        for (i = shellWindows.length - 1; i >= 0; i--) {
            var win = shellWindows[i]
            if (win.closing)
                continue
            var kind = "window"
            var detail = ""
            if (win.minimized) {
                kind = "minimized"
                detail = "minimised in workspace " + (win.workspaceIndex + 1)
            } else if (win.inPictureInPicture) {
                kind = "picture-in-picture"
                detail = "floating in the PiP broker"
            } else if (win.activeSnapLayout !== "") {
                detail = "snapped into a " + win.activeSnapLayout + " layout"
            }
            list.push({
                          key: win.launchFile,
                          appName: win.appName,
                          iconSource: win.iconSource,
                          iconColor: win.iconColor,
                          kind: kind,
                          groupKey: "shell",
                          groupLabel: "Shell windows",
                          tabText: "",
                          detail: detail
                      })
        }
        // Own-frame QWindow apps (real windows that keep their own frames).
        for (var key in openWindows) {
            var root = openWindows[key]
            if (root === null || root.minimized !== undefined)
                continue   // AppWindow entries were handled above
            var isBrowser = (key === "qrc:/Apps/Browser/VoltraBrowser.qml")
            list.push({
                          key: key,
                          appName: root.title && root.title.length > 0 ? String(root.title) : key,
                          iconSource: "browser",
                          iconColor: isBrowser ? "#4285F4" : "#9aa0b5",
                          kind: "own frame",
                          groupKey: isBrowser ? "browser" : "ownframe",
                          groupLabel: isBrowser
                                      ? "VoltraBrowser - no tab list available (web engine unavailable)"
                                      : "Own-frame windows",
                          tabText: "",
                          // The web engine module is not part of this Qt
                          // build, so the browser's own tab list cannot be
                          // read; this line is the honest status, verbatim.
                          detail: isBrowser
                                  ? "no tab list available (web engine unavailable)"
                                  : "keeps its own QWindow frame"
                      })
        }
        altTabEntries = list
    }

    function activateAltTabEntry(key) {
        var win = openWindows[key]
        if (!win)
            return
        if (win.contentItem !== undefined) {
            // own QWindow frame
            if (typeof win.raise === "function")
                win.raise()
            if (typeof win.show === "function")
                win.show()
        } else {
            if (win.workspaceIndex !== activeWorkspace)
                switchWorkspace(win.workspaceIndex)
            if (win.minimized)
                win.restoreWindow()
            win.focusNow()
        }
        bumpActivity()
    }

    function cancelAltTab() {
        // Nothing to undo: the overlay never moved focus away - commitment
        // is the only action (stated here because it is a real invariant).
        bumpActivity()
    }

    // ------------------------------------------------------------------
    // Notification history (toasts land here as they truly fire)
    // ------------------------------------------------------------------
    function clearNotifications() {
        notificationEntries = []
    }

    // Real structured notification payload. Legacy two-argument callers keep
    // working; actions/meeting/approval providers pass a third payload object:
    //   { source, kind: info|message|meeting|approval|activity,
    //     priority: low|normal|high|critical, group, allowsReply }
    property int notificationIdCounter: 0

    function doNotDisturbActive() {
        if (SettingsEngine.doNotDisturbEnabled)
            return true
        return controlCentre.dndScheduledActive()
    }

    function shellToastSuppressed() {
        // Focus mode silences everything non-critical; DND keeps criticals.
        if (SettingsEngine.focusModeEnabled)
            return true
        if (doNotDisturbActive())
            return true
        return false
    }

    function pushNotification(title, message, payload) {
        var now = new Date()
        var pad = function (v) { return v < 10 ? "0" + v : "" + v }
        var stamp = pad(now.getHours()) + ":" + pad(now.getMinutes())
                    + ":" + pad(now.getSeconds())
        var meta = payload !== undefined && payload !== null ? payload : {}
        var kind = meta.kind !== undefined ? meta.kind : "info"
        var priority = meta.priority !== undefined ? meta.priority : "normal"

        var list = notificationEntries.slice()
        list.unshift({
            id: notificationIdCounter++,
            title: String(title),
            message: String(message),
            stamp: stamp,
            stampAsInt: now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds(),
            source: meta.source !== undefined ? String(meta.source) : "",
            kind: kind,
            priority: priority,
            group: meta.group !== undefined ? String(meta.group) : "",
            allowsReply: meta.allowsReply !== undefined ? meta.allowsReply : kind === "message",
            acknowledged: false,
            resolution: ""
        })
        while (list.length > 40)
            list.pop()
        notificationEntries = list

        // Real gating: focus mode silences toasts; DND surfaces only criticals;
        // game mode pauses low/normal activity banners while playing.
        if (SettingsEngine.focusModeEnabled && priority !== "critical")
            return
        if (doNotDisturbActive() && priority !== "critical")
            return
        if (SettingsEngine.gameModeEnabled && kind === "activity" && priority === "normal")
            return
        globalNotification.showNotification(String(title), String(message))
    }

    // Meeting accept/decline + family approvals: real state mutation on the
    // centre's own history, so the resolved entry stays truthful.
    function resolveNotification(modelData, resolution) {
        var key = modelData.id
        var list = []
        for (var i = 0; i < notificationEntries.length; ++i) {
            var e = notificationEntries[i]
            if (e.id === key) {
                e = Object.assign({}, e, { acknowledged: true, resolution: resolution })
            }
            list.push(e)
        }
        notificationEntries = list
    }

    // ------------------------------------------------------------------------
    // Live Activities - real provider API. Sources push here:
    //   VoltraDaemon.aggregator.telemetryUpdated (games, real),
    //   VoltraDaemon.vault extract progress (real),
    //   any app calling desktop.updateActivity(...)
    // Scores / deliveries have no local provider wired - nothing invents them.
    // ------------------------------------------------------------------------
    property var liveActivities: []

    function registerActivity(id, title, subtitle, tint, progress) {
        var list = liveActivities.slice()
        var updated = false
        for (var i = 0; i < list.length; ++i) {
            if (list[i].id === id) {
                list[i] = { id: id, title: title, subtitle: subtitle,
                            tint: tint, progress: progress, finished: false }
                updated = true
                break
            }
        }
        if (!updated)
            list.push({ id: id, title: title, subtitle: subtitle,
                        tint: tint, progress: progress, finished: false })
        while (list.length > 12)
            list.shift()
        liveActivities = list
    }

    function updateActivity(id, subtitle, progress) {
        var list = liveActivities.slice()
        for (var i = 0; i < list.length; ++i) {
            if (list[i].id === id) {
                list[i] = { id: id, title: list[i].title,
                            subtitle: subtitle !== null ? subtitle : list[i].subtitle,
                            tint: list[i].tint,
                            progress: progress !== undefined ? progress : list[i].progress,
                            finished: false }
                liveActivities = list
                return
            }
        }
    }

    function finishActivity(id) {
        var list = liveActivities.slice()
        for (var i = 0; i < list.length; ++i) {
            if (list[i].id === id) {
                list[i] = { id: id, title: list[i].title, subtitle: list[i].subtitle,
                            tint: list[i].tint, progress: 1.0, finished: true }
                liveActivities = list
                return
            }
        }
    }

    function dropActivity(id) {
        var list = []
        for (var i = 0; i < liveActivities.length; ++i)
            if (liveActivities[i].id !== id)
                list.push(liveActivities[i])
        liveActivities = list
    }

    // ------------------------------------------------------------------------
    // Screenshot: real contentItem.grabToImage, written to the user's real
    // Pictures directory. Callback gets (path, ok, error).
    // ------------------------------------------------------------------------
    function takeDesktopScreenshot(done) {
        var dir = VoltraDaemon.picturesDirectory()
        var fsDir = dir.replace(/\\/g, "/")
        if (fsDir.length > 0 && fsDir.charAt(fsDir.length - 1) !== "/")
            fsDir += "/"
        var now = new Date()
        var pad = function (v) { return v < 10 ? "0" + v : "" + v }
        var path = fsDir + "VoltaOS_" + now.getFullYear()
                   + pad(now.getMonth() + 1) + pad(now.getDate())
                   + "_" + pad(now.getHours()) + pad(now.getMinutes())
                   + pad(now.getSeconds()) + ".png"

        function announce(ok, detail) {
            if (!ok) {
                pushNotification("Screenshot failed", detail, { priority: "low" })
                return
            }
            pushNotification("Screenshot saved", path, { kind: "info", priority: "normal" })
        }

        desktop.contentItem.grabToImage(function (result) {
            if (result === undefined || result.image === undefined) {
                done(path, false, "grab produced no image")
                announce(false, "grab produced no image")
                return
            }
            var ok = result.image.saveToFile(path)
            if (!ok) {
                done(path, false, "could not write " + path)
                announce(false, "could not write " + path)
                return
            }
            done(path, true, "")
            announce(true, "")
        })
    }

    // ------------------------------------------------------------------------
    // Now Playing entry point: any component can start real playback through
    // here so the widget is touched by exactly the same player state.
    // ------------------------------------------------------------------------
    function openMedia(path, title) {
        VoltraDaemon.sound.playMedia(path, title)
    }

    // Location indicator: lit only during a real weather refresh cycle.
    property bool locationPrivacyActive: false

    // ------------------------------------------------------------------
    // Quick Look target resolution - reads the REAL selection state of the
    // Files app through the daemon's file system model. Nothing is guessed:
    // no selection anywhere means Quick Look says exactly that.
    // ------------------------------------------------------------------
    function quickLookTarget() {
        var fsVoltraDaemon = VoltraDaemon.fileSystem
        if (fsVoltraDaemon === null || fsVoltraDaemon === undefined)
            return null
        var selector = null
        var win = openWindows["qrc:/Apps/Files/VoltraFiles.qml"]
        if (win && win.contentLoader !== undefined && win.contentLoader.item !== null
                && win.contentLoader.item.fileGrid !== undefined)
            selector = win.contentLoader.item.fileGrid
        if (selector === null || selector.selectedIndex === undefined
                || selector.selectedIndex < 0)
            return null
        var modelIndex = fsVoltraDaemon.index(selector.selectedIndex, 0)
        var name = String(fsVoltraDaemon.data(modelIndex, 257))   // NameRole
        var type = String(fsVoltraDaemon.data(modelIndex, 258))   // TypeRole
        if (name.length === 0)
            return null
        var dir = String(fsVoltraDaemon.currentPath).replace(/\\/g, "/")
        if (dir.length > 0 && dir.charAt(dir.length - 1) !== "/")
            dir += "/"
        return { path: dir + name, name: name, type: type }
    }

    function toggleQuickLook() {
        if (quickLookPanel.visible) {
            quickLookPanel.dismiss()
            return
        }
        var target = quickLookTarget()
        if (target === null) {
            globalNotification.showNotification("Quick Look",
                                                "no file is selected in Files - select one and press Space again")
            return
        }
        quickLookPath = target.path
        quickLookName = target.name
        quickLookPanel.present(quickLookPath, quickLookName)
    }

    // ------------------------------------------------------------------
    // Console Mode data rails - the real catalogs
    // ------------------------------------------------------------------
    property int consoleDataBump: 0

    // Same catalog GameHub really offers (identical entries, identical
    // URIs) launched through the REAL aggregator backend.
    readonly property var consoleGameCatalog: [
        { name: "Cyberpunk 2077", color: "#eab308", store: "steam", uri: "steam://rungameid/1091500" },
        { name: "Fortnite", color: "#3b82f6", store: "epic", uri: "com.epicgames.launcher://apps/fn%3A4%3Acore?action=launch&silent=true" },
        { name: "Roblox", color: "#ef4444", store: "voltra", uri: "roblox://placeId=1818" },
        { name: "Elden Ring", color: "#d4af37", store: "steam", uri: "steam://rungameid/1245620" }
    ]

    function consoleTileList() {
        var list = []
        for (var i = 0; i < appsModel.count; i++) {
            var app = appsModel.get(i)
            list.push({ name: app.name, iconSource: app.iconSource,
                        iconColor: app.iconColor, launchFile: app.launchFile,
                        appType: app.appType })
        }
        return list
    }

    readonly property var consoleTiles: consoleDataBump >= 0 ? consoleTileList() : []

    function consoleRecentList() {
        var list = []
        for (var r = 0; r < recentAppsModel.count; r++)
            list.push(recentAppsModel.get(r))
        return list
    }

    readonly property var consoleRecents: consoleDataBump >= 0 ? consoleRecentList() : []

    readonly property var consoleGames: consoleGameCatalog

    // Real vault/PiP-adjacent touch: keeps an open Secure Folder session
    // alive while the user works the shell.
    function bumpActivity() {
        if (typeof VoltraDaemon !== "undefined" && VoltraDaemon !== null
                && VoltraDaemon.vault !== null && VoltraDaemon !== null)
            VoltraDaemon.vault.bumpActivity()
    }

    // ------------------------------------------------------------------
    // Edge "back": close the frontmost shell surface, one at a time.
    // ------------------------------------------------------------------
    function edgeBack() {
        if (consoleDash.visible)            { consoleDash.dismiss();       return true }
        if (workspacesPane.visible)         { workspacesPane.dismiss();    return true }
        if (altTabOverlay.visible)          { altTabOverlay.cancel();      return true }
        if (quickLookPanel.visible)         { quickLookPanel.dismiss();    return true }
        if (secureFolderPanel.visible)      { secureFolderPanel.dismiss(); return true }
        if (controlCentre.visible)          { controlCentre.dismiss();     return true }
        if (notificationCentre.visible)     { notificationCentre.dismiss();return true }
        if (liveActivitiesPanel.visible)    { liveActivitiesPanel.dismiss(); return true }
        if (displayPowerPanel.visible)      { displayPowerPanel.dismiss(); return true }
        if (snapLayoutsPanel.visible)       { snapLayoutsPanel.dismiss();  return true }
        if (notificationsPanel.visible)     { notificationsPanel.dismiss();return true }
        if (isXakAIOpen)                    { isXakAIOpen = false;         return true }
        if (isAppLauncherOpen)              { isAppLauncherOpen = false;   return true }
        return false
    }

    function createShellWindow(launchFile, name, iconSource, iconColor) {
        var comp = Qt.createComponent("qrc:/Core/AppWindow.qml")
        if (comp.status === Component.Error) {
            globalNotification.showNotification("Launch failed",
                                                name + ": " + comp.errorString())
            return
        }
        var win = comp.createObject(desktop.contentItem, {
            appName: name,
            iconSource: iconSource,
            iconColor: iconColor,
            launchFile: launchFile,
            shell: desktop
        })
        if (!win) {
            globalNotification.showNotification("Launch failed",
                                                name + ": window frame could not be created")
            return
        }
        // A real cascade: each shell window lands slightly offset from the
        // last (manual x/y is safe here - these are unanchored floating
        // windows, the project's crash rule covers anchored stage items).
        var base = shellWindows.length % 6
        win.x = 120 + base * 36
        win.y = 90 + base * 32
        win.width = 980
        win.height = 660
        openWindows[launchFile] = win
        win.openAnimated()
        win.focusNow()
        rememberRecent(launchFile, name, iconSource, iconColor)
        globalNotification.showNotification("Launched", name)
        VoltraDaemon.launchApplication(name, "qml")
    }


    // =========================================================================
    // VOLUME CONTROL (Bottom Right)
    // =========================================================================
    Rectangle {
        id: volumeControl
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.margins: 20
        width: 60; height: 120
        radius: 12
        color: Qt.rgba(10/255, 10/255, 15/255, 0.7)
        border.color: Qt.rgba(255/255, 255/255, 255/255, 0.1)
        visible: isAppLauncherOpen || isXakAIOpen

        ColumnLayout {
            anchors.centerIn: parent
            spacing: 10

            Text { text: soundEnabled ? "VOL" : "MUTE"; color: soundEnabled ? "#00FFCC" : "#666666"; font.pixelSize: 11; font.bold: true; font.family: "DM Sans" }
            Rectangle { width: 8; height: 60; radius: 4; color: "#33FFFFFF"; Layout.fillWidth: true; Layout.fillHeight: true; Rectangle { width: 4; height: 40; radius: 2; color: soundEnabled ? "#00FFCC" : "#666666"; anchors.centerIn: parent } }
            MouseArea { anchors.fill: parent; onClicked: { soundEnabled = !soundEnabled; VoltraDaemon.soundEnabled = soundEnabled } }
            Text { text: soundEnabled ? "On" : "Off"; color: "#a0a0a0"; font.pixelSize: 11; font.family: "DM Sans" }
        }
    }

    // =========================================================================
    // VOLT SHELL OVERLAYS + GHOST + EDGES
    // =========================================================================
    // Snap ghost: the live FREE rectangle the shell draws at real slot
    // geometry while a window is dragged against an edge or while the
    // snap-layout picker hovers a slot.
    // =========================================================================
    Rectangle {
        id: snapGhost
        visible: false
        x: snapGhostFrame !== null ? snapGhostFrame.x : 0
        y: snapGhostFrame !== null ? snapGhostFrame.y : 0
        width: snapGhostFrame !== null ? snapGhostFrame.width : 0
        height: snapGhostFrame !== null ? snapGhostFrame.height : 0
        radius: 12
        color: Qt.rgba(168/255, 85/255, 247/255, 0.14)
        border.color: Qt.rgba(168/255, 85/255, 247/255, 0.75)
        border.width: 2
        z: 5

        Behavior on x { NumberAnimation { duration: 120; easing.type: Easing.OutCubic } }
        Behavior on y { NumberAnimation { duration: 120; easing.type: Easing.OutCubic } }
        Behavior on width { NumberAnimation { duration: 120; easing.type: Easing.OutCubic } }
        Behavior on height { NumberAnimation { duration: 120; easing.type: Easing.OutCubic } }
    }

    // ------------------------------------------------------------------
    // Overlays (each manages its own present/dismiss lifecycle)
    // ------------------------------------------------------------------
    SnapLayoutsPanel {
        id: snapLayoutsPanel
        shell: desktop
        focusedWindowTitle: focusedWindow ? focusedWindow.appName : ""
        draggingWindowPresent: desktop.draggingWindowPresent
        anchors.horizontalCenter: parent.horizontalCenter
        y: 90
        z: 58
    }

    WorkspacesPane {
        id: workspacesPane
        shell: desktop
        z: 56
        onWorkspaceActivated: (idx) => switchWorkspace(idx)
        onWindowActivated: (winRef) => {
            if (winRef.workspaceIndex !== activeWorkspace)
                switchWorkspace(winRef.workspaceIndex)
            if (winRef.minimized)
                winRef.restoreWindow()
            winRef.focusNow()
        }
    }

    AltTabOverlay {
        id: altTabOverlay
        shell: desktop
        z: 64
    }

    QuickLookPanel {
        id: quickLookPanel
        shell: desktop
        z: 66
    }

    DisplayPowerPanel {
        id: displayPowerPanel
        shell: desktop
        z: 60
    }

    SecureFolderPanel {
        id: secureFolderPanel
        shell: desktop
        z: 70
    }

    NotificationsPanel {
        id: notificationsPanel
        shell: desktop
        z: 62
    }

    // Full Notification Centre: grouping, prioritisation, inline reply,
    // meeting responses and family approvals over the real history.
    NotificationCentre {
        id: notificationCentre
        shell: desktop
        z: 62
    }

    // Control Centre: 16 quick-action tiles bound to real backends.
    ControlCentre {
        id: controlCentre
        shell: desktop
        z: 63
    }

    // Live Activities: pushed by the aggregator (games), the Vault (extracts)
    // and any provider using the registerActivity API.
    LiveActivitiesPanel {
        id: liveActivitiesPanel
        shell: desktop
        z: 61
    }

    // Privacy dots: camera / mic / location, showing REAL service usage only.
    PrivacyIndicatorsLayer {
        id: privacyIndicators
        shell: desktop
        anchors.top: parent.top
        anchors.right: parent.right
        anchors.margins: 10
        z: 41
    }

    // Now Playing: the real player state from SoundService, floating widget.
    NowPlayingWidget {
        id: nowPlayingWidget
        shell: desktop
        anchors.top: privacyIndicators.bottom
        anchors.right: parent.right
        anchors.topMargin: 8
        anchors.rightMargin: 10
        z: 41
    }

    // ------------------------------------------------------------------------
    // Live activity sources - the real feeds this build actually has:
    //   games   -> GameAggregatorService.telemetryUpdated
    //   vault   -> Secure Vault extract progress (pushed by the vault panel)
    //   weather -> location indicator flag wraps refresh cycles
    // ------------------------------------------------------------------------
    Connections {
        target: VoltraDaemon.aggregator
        function onTelemetryUpdated(gameName, totalPlaytimeMinutes) {
            registerActivity("game:" + gameName, gameName,
                             totalPlaytimeMinutes + " minutes played",
                             "#34d399", undefined)
        }
        function onGameStarted(gameName) {
            registerActivity("game:" + gameName, gameName, "playing", "#34d399", undefined)
            pushNotification("Game started", gameName,
                             { source: "Aggregator", kind: "activity", priority: "normal" })
        }
        function onGameExited(gameName, sessionPlaytimeMinutes) {
            finishActivity("game:" + gameName)
            pushNotification("Game session ended",
                             gameName + ": " + sessionPlaytimeMinutes + " minutes this session",
                             { source: "Aggregator", kind: "info", priority: "low" })
        }
        ignoreUnknownSignals: true
    }

    // Weather refreshes touch the real geolocation lookup; the location dot
    // stays lit for the duration of the cycle only.
    function weatherLocationCycle() {
        locationPrivacyActive = true
        VoltraDaemon.weather.refreshWeather()
    }
    onLocationPrivacyActiveChanged: if (locationPrivacyActive) locationPrivacyOff.restart()
    Timer {
        id: locationPrivacyOff
        interval: 6000
        onTriggered: desktop.locationPrivacyActive = false
    }
    Connections {
        target: VoltraDaemon.weather
        function onWeatherChanged() { desktop.locationPrivacyActive = false }
        ignoreUnknownSignals: true
    }

    // Night mode + brightness: one real screen blanket. Brightness maps the
    // shared blanket level (0 = fully lit, 100 = strongest dim); night mode
    // tints that same blanket warm instead of neutral black.
    Rectangle {
        id: screenBlanket
        anchors.fill: parent
        color: SettingsEngine.nightModeEnabled ? "#ff8800" : "#000000"
        opacity: SettingsEngine.nightModeEnabled
                 ? Math.max(0.18, (SettingsEngine.nightModeWarmth / 100.0) * 0.55)
                 : (SettingsEngine.nightModeWarmth / 100.0) * 0.55
        visible: opacity > 0.001
        z: 30
        Behavior on opacity { NumberAnimation { duration: 250 } }
        Behavior on color { ColorAnimation { duration: 250 } }
        MouseArea { anchors.fill: parent; enabled: false }
    }

    ConsoleMode {
        id: consoleDash
        shell: desktop
        consoleTiles: desktop.consoleTiles
        consoleGames: desktop.consoleGames
        consoleRecents: desktop.consoleRecents
        onLaunchApp: (tile) => desktop.launchApplication(tile.launchFile, tile.name, tile.iconSource, tile.iconColor)
        onLaunchGame: (gameTile) => {
            VoltraDaemon.aggregator.launchGame(gameTile.uri, gameTile.name)
            globalNotification.showNotification("Game launch",
                                                gameTile.name + " via the aggregator (" + gameTile.store + ")")
        }
        onOpenPowerPanel: displayPowerPanel.present()
        onOpenVaultPanel: secureFolderPanel.present()
        onOpenWorkspaces: workspacesPane.present()
        z: 65
    }

    // ------------------------------------------------------------------
    // Workspace switcher bar (top-left; centres stay free)
    // ------------------------------------------------------------------
    Row {
        id: workspaceBar
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.margins: 16
        spacing: 8
        z: 40

        Repeater {
            model: ["Main", "Work", "Studio", "Guest"]
            delegate: Rectangle {
                width: 68; height: 22; radius: 11
                color: desktop.activeWorkspace === index
                       ? Qt.rgba(168/255, 85/255, 247/255, 0.28)
                       : Qt.rgba(255/255, 255/255, 255/255, 0.07)
                border.color: desktop.activeWorkspace === index ? "#a855f7" : Qt.rgba(255/255, 255/255, 255/255, 0.15)
                Behavior on color { ColorAnimation { duration: 140 } }

                Text {
                    anchors.centerIn: parent
                    text: (index + 1) + " " + modelData
                    color: desktop.activeWorkspace === index ? "#ecd9ff" : "#8d8da8"
                    font.family: "Inter"
                    font.pixelSize: 10
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: switchWorkspace(index)
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Edge gestures - real touch-style edges. The right edge stays the
    // Xak AI yellow click line by design (it already lives there).
    //   left edge  = back (closes the frontmost shell surface),
    //   top edge   = notification centre,
    //   bottom edge= app grid.
    // These strips are declared BEFORE any dynamically created shell
    // window, so an open window near the edge keeps mouse priority there
    // (later-created siblings receive events first).
    // ------------------------------------------------------------------
    MouseArea {
        id: edgeLeftBack
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        width: 10
        z: 4            // below the shell-window z band (10+); an open
                        // window near the edge keeps mouse priority there
        onClicked: edgeBack()
    }

    MouseArea {
        id: edgeTopNotifications
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        height: 8
        z: 4
        onClicked: notificationCentre.present()
    }

    // Right half of the top edge opens the Control Centre; the left half
    // keeps the Notification Centre so both stay one swat away.
    MouseArea {
        id: edgeTopControl
        anchors.top: parent.top
        anchors.right: parent.right
        width: parent.width / 2
        height: 8
        z: 4
        onClicked: controlCentre.present()
    }

    MouseArea {
        id: edgeBottomApps
        anchors.bottom: parent.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        height: 8
        z: 4
        onClicked: {
            isAppLauncherOpen = true
            isXakAIOpen = false
        }
    }

    // ------------------------------------------------------------------
    // Overlay housekeeping: Escape closes whatever the shell has open.
    // The Keyboard handler below keeps its own shortcuts.
    // ------------------------------------------------------------------
    // (handled in the existing Keys.onPressed at the file's end)

    // =========================================================================
    // APP LAUNCHING, UNIVERSAL SEARCH, ICON ART
    // =========================================================================
    // Launch roots are mixed: some apps are Window (own frame), some are Item
    // (meant to live inside a shell). Both are handled for real here - the
    // daemon's launchApplication() only logs, it does not create windows.
    //
    // Item-rooted apps now live inside a real AppWindow frame (the Volt
    // Shell window): chrome, snap, PiP, workspaces. The mapping below is the
    // actual root type of every launchable app QML in this repository - a
    // launch path not present in the table falls back to the old full-screen
    // bare host, and nothing pretends otherwise.
    property var openWindows: ({})   // launchFile -> created root object (AppWindow wrapper or raw QWindow)

    readonly property var itemRootLaunches:({
        "qrc:/Apps/Drive/XakteirDrive.qml": true,
        "qrc:/Apps/Installer/VoltraInstaller.qml": true,
        "qrc:/SystemSettings.qml": true,
        "qrc:/Apps/Files/VoltMaster.qml": true,
        "qrc:/Apps/Terminal/VoltTerm.qml": true,
        "qrc:/Apps/Stream/XakteirStream.qml": true
    })

    function launchApplication(launchFile, name, iconSource, iconColor) {
        if (!launchFile || launchFile.length === 0)
            return

        // Already running? Raise it instead of stacking a duplicate.
        var existing = openWindows[launchFile]
        if (existing) {
            raiseApplicationRoot(existing, name)
            globalNotification.showNotification("Already open", name)
            return
        }

        // Item-rooted: host inside a real AppWindow (the shell supplies the
        // frame; the Loader inside it loads the app content).
        if (itemRootLaunches[launchFile] === true) {
            createShellWindow(launchFile, name, iconSource, iconColor)
            return
        }

        var comp = Qt.createComponent(launchFile)
        if (comp.status === Component.Error) {
            globalNotification.showNotification("Launch failed",
                                                name + ": " + comp.errorString())
            return
        }

        // Create unparented first: Window roots must not be QObject-parented
        // to an Item, and Item roots get reparented onto the shell below.
        var root = comp.createObject(null)
        if (!root) {
            globalNotification.showNotification("Launch failed",
                                                name + ": component created no object")
            return
        }

        if (root.title !== undefined && root.contentItem !== undefined) {
            // Real QWindow-backed app: show its own frame and track it for
            // Alt+Tab (own-frame windows are real, they simply keep their
            // own window frame and its close/raise semantics).
            if (root.visible !== undefined && !root.visible)
                root.visible = true
            if (typeof root.show === "function")
                root.show()
            openWindows[launchFile] = root
            // Watch the real closing signal so the registry stays truthful.
            var closedKey = launchFile
            try {
                root.closing.connect(function() { ownFrameClosed(closedKey) })
            } catch (e) {
                // if the root lacks a closing signal the entry is dropped
                // when Alt+Tab next refreshes instead.
            }
            rebuildAltTabEntries()
        } else {
            // Unknown Item root not present in the root-type table: it is
            // hosted bare on the content item exactly as before (no chrome),
            // which is stated here openly rather than faked.
            root.parent = desktop.contentItem
            if (root.width === 0 || root.height === 0) {
                root.width = desktop.width
                root.height = desktop.height
            }
            openWindows[launchFile] = root
        }

        rememberRecent(launchFile, name, iconSource, iconColor)
        globalNotification.showNotification("Launched", name)

        // The daemon still records the spawn (kernel-side window bookkeeping).
        VoltraDaemon.launchApplication(name, "qml")
    }

    function raiseApplicationRoot(root, name) {
        if (!root)
            return
        if (root.contentItem !== undefined) {
            // own QWindow frame
            if (typeof root.raise === "function")
                root.raise()
            if (typeof root.show === "function")
                root.show()
        } else if (root.minimized !== undefined) {
            // AppWindow wrapper - un-minimise first so the user actually
            // sees the window come back, then raise it in the shell.
            if (root.minimized)
                root.restoreWindow()
            if (root.workspaceIndex !== activeWorkspace)
                switchWorkspace(root.workspaceIndex)
            root.focusNow()
        } else {
            // bare-host unknown root
            if (typeof root.raise === "function")
                root.raise()
        }
    }

    function ownFrameClosed(key) {
        // A real QWindow-backed app closed itself; drop it from the registry
        // so relaunching truly spawns a fresh instance.
        delete openWindows[key]
        rebuildAltTabEntries()
    }

    function rememberRecent(launchFile, name, iconSource, iconColor) {
        for (var i = 0; i < recentAppsModel.count; i++) {
            if (recentAppsModel.get(i).launchFile === launchFile)
                recentAppsModel.remove(i)
        }
        recentAppsModel.insert(0, { name: name, iconSource: iconSource,
                                    iconColor: iconColor, launchFile: launchFile,
                                    appType: "recent" })
        while (recentAppsModel.count > 8)
            recentAppsModel.remove(recentAppsModel.count - 1)
        // Console Mode's recents rail reads the same genuine list; a bump
        // forces its mirror to rebuild.
        consoleDataBump += 1
    }

    // Universal search: filters every launchable app by name/type/path.
    function updateSearch(query) {
        searchModel.clear()
        var q = query.trim().toLowerCase()
        if (q.length === 0) {
            searchResults.visible = false
            return
        }
        searchResults.visible = true
        for (var i = 0; i < appsModel.count; i++) {
            var app = appsModel.get(i)
            if (app.name.toLowerCase().indexOf(q) !== -1
                    || app.appType.toLowerCase().indexOf(q) !== -1
                    || app.launchFile.toLowerCase().indexOf(q) !== -1) {
                searchModel.append({ name: app.name, iconSource: app.iconSource,
                                     iconColor: app.iconColor, appType: app.appType,
                                     launchFile: app.launchFile })
            }
        }
        if (searchModel.count === 0) {
            searchModel.append({ name: "No apps match \"" + query.trim() + "\"",
                                 iconSource: "search", iconColor: "#6d7690",
                                 appType: "search", launchFile: "" })
        }
    }

    // App icon art: vector paths drawn into a w x h box, one branch per
    // iconSource. Text-free and emoji-free by construction.
    function drawAppIcon(ctx, kind, color, w, h) {
        if (w === undefined || h === undefined) { w = 32; h = 32 }
        var s = Math.min(w, h)
        var cx = w / 2, cy = h / 2
        ctx.save()
        ctx.strokeStyle = color
        ctx.fillStyle = color
        ctx.lineWidth = Math.max(1.5, s * 0.08)
        ctx.lineCap = "round"
        ctx.lineJoin = "round"

        if (kind === "folder" || kind === "file-disk") {
            ctx.beginPath()
            ctx.moveTo(cx - s * 0.40, cy - s * 0.14)
            ctx.lineTo(cx - s * 0.10, cy - s * 0.14)
            ctx.lineTo(cx - s * 0.02, cy - s * 0.30)
            ctx.lineTo(cx + s * 0.40, cy - s * 0.30)
            ctx.lineTo(cx + s * 0.40, cy + s * 0.34)
            ctx.lineTo(cx - s * 0.40, cy + s * 0.34)
            ctx.closePath()
            ctx.fill()
        } else if (kind === "browser") {
            ctx.beginPath(); ctx.arc(cx, cy, s * 0.38, 0, Math.PI * 2); ctx.stroke()
            ctx.beginPath(); ctx.ellipse(cx, cy, s * 0.16, s * 0.38, 0, 0, Math.PI * 2); ctx.stroke()
            ctx.beginPath(); ctx.moveTo(cx - s * 0.38, cy); ctx.lineTo(cx + s * 0.38, cy); ctx.stroke()
        } else if (kind === "terminal") {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.40, cy - s * 0.30, s * 0.80, s * 0.60, s * 0.08)
            else ctx.rect(cx - s * 0.40, cy - s * 0.30, s * 0.80, s * 0.60)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx - s * 0.22, cy - s * 0.12)
            ctx.lineTo(cx - s * 0.08, cy)
            ctx.lineTo(cx - s * 0.22, cy + s * 0.12)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx + s * 0.04, cy + s * 0.14)
            ctx.lineTo(cx + s * 0.24, cy + s * 0.14)
            ctx.stroke()
        } else if (kind === "code") {
            ctx.beginPath()
            ctx.moveTo(cx - s * 0.12, cy - s * 0.26)
            ctx.lineTo(cx - s * 0.34, cy)
            ctx.lineTo(cx - s * 0.12, cy + s * 0.26)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx + s * 0.12, cy - s * 0.26)
            ctx.lineTo(cx + s * 0.34, cy)
            ctx.lineTo(cx + s * 0.12, cy + s * 0.26)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx + s * 0.04, cy - s * 0.30)
            ctx.lineTo(cx - s * 0.04, cy + s * 0.30)
            ctx.stroke()
        } else if (kind === "video") {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.40, cy - s * 0.28, s * 0.80, s * 0.56, s * 0.08)
            else ctx.rect(cx - s * 0.40, cy - s * 0.28, s * 0.80, s * 0.56)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx - s * 0.08, cy - s * 0.14)
            ctx.lineTo(cx + s * 0.18, cy)
            ctx.lineTo(cx - s * 0.08, cy + s * 0.14)
            ctx.closePath()
            ctx.fill()
        } else if (kind === "settings") {
            for (var g = 0; g < 3; g++) {
                var y = cy - s * 0.22 + g * s * 0.22
                ctx.beginPath()
                ctx.moveTo(cx - s * 0.36, y)
                ctx.lineTo(cx + s * 0.36, y)
                ctx.stroke()
                var kx = cx + (g % 2 === 0 ? -s * 0.12 : s * 0.12)
                ctx.beginPath(); ctx.arc(kx, y, s * 0.09, 0, Math.PI * 2); ctx.fill()
            }
        } else if (kind === "setup") {
            ctx.beginPath(); ctx.arc(cx, cy, s * 0.30, 0, Math.PI * 2); ctx.stroke()
            for (var t = 0; t < 8; t++) {
                var a = t / 8 * Math.PI * 2
                ctx.beginPath()
                ctx.moveTo(cx + Math.cos(a) * s * 0.32, cy + Math.sin(a) * s * 0.32)
                ctx.lineTo(cx + Math.cos(a) * s * 0.42, cy + Math.sin(a) * s * 0.42)
                ctx.stroke()
            }
            ctx.beginPath(); ctx.arc(cx, cy, s * 0.10, 0, Math.PI * 2); ctx.fill()
        } else if (kind === "store") {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.32, cy - s * 0.12, s * 0.64, s * 0.46, s * 0.06)
            else ctx.rect(cx - s * 0.32, cy - s * 0.12, s * 0.64, s * 0.46)
            ctx.stroke()
            ctx.beginPath()
            ctx.arc(cx, cy - s * 0.12, s * 0.16, Math.PI, 0)
            ctx.stroke()
        } else if (kind === "mail") {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.38, cy - s * 0.26, s * 0.76, s * 0.52, s * 0.06)
            else ctx.rect(cx - s * 0.38, cy - s * 0.26, s * 0.76, s * 0.52)
            ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx - s * 0.34, cy - s * 0.20)
            ctx.lineTo(cx, cy + s * 0.06)
            ctx.lineTo(cx + s * 0.34, cy - s * 0.20)
            ctx.stroke()
        } else if (kind === "chat") {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.36, cy - s * 0.30, s * 0.72, s * 0.48, s * 0.10)
            else ctx.rect(cx - s * 0.36, cy - s * 0.30, s * 0.72, s * 0.48)
            ctx.fill()
            ctx.beginPath()
            ctx.moveTo(cx - s * 0.16, cy + s * 0.16)
            ctx.lineTo(cx - s * 0.26, cy + s * 0.34)
            ctx.lineTo(cx - s * 0.02, cy + s * 0.18)
            ctx.closePath()
            ctx.fill()
        } else if (kind === "ai") {
            ctx.beginPath()
            ctx.moveTo(cx, cy - s * 0.40)
            ctx.quadraticCurveTo(cx + s * 0.06, cy - s * 0.06, cx + s * 0.40, cy)
            ctx.quadraticCurveTo(cx + s * 0.06, cy + s * 0.06, cx, cy + s * 0.40)
            ctx.quadraticCurveTo(cx - s * 0.06, cy + s * 0.06, cx - s * 0.40, cy)
            ctx.quadraticCurveTo(cx - s * 0.06, cy - s * 0.06, cx, cy - s * 0.40)
            ctx.closePath()
            ctx.fill()
        } else if (kind === "studio") {
            ctx.beginPath(); ctx.arc(cx, cy, s * 0.34, 0, Math.PI * 2); ctx.stroke()
            var dots = [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]]
            for (var d = 0; d < dots.length; d++) {
                ctx.beginPath()
                ctx.arc(cx + dots[d][0] * s, cy + dots[d][1] * s, s * 0.07, 0, Math.PI * 2)
                ctx.fill()
            }
        } else if (kind === "weather") {
            ctx.beginPath(); ctx.arc(cx - s * 0.06, cy - s * 0.06, s * 0.20, 0, Math.PI * 2); ctx.fill()
            for (var r = 0; r < 8; r++) {
                var ra = r / 8 * Math.PI * 2
                ctx.beginPath()
                ctx.moveTo(cx - s * 0.06 + Math.cos(ra) * s * 0.26, cy - s * 0.06 + Math.sin(ra) * s * 0.26)
                ctx.lineTo(cx - s * 0.06 + Math.cos(ra) * s * 0.36, cy - s * 0.06 + Math.sin(ra) * s * 0.36)
                ctx.stroke()
            }
        } else if (kind === "camera") {
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.40, cy - s * 0.26, s * 0.80, s * 0.52, s * 0.07)
            else ctx.rect(cx - s * 0.40, cy - s * 0.26, s * 0.80, s * 0.52)
            ctx.stroke()
            ctx.beginPath(); ctx.arc(cx, cy, s * 0.15, 0, Math.PI * 2); ctx.stroke()
            ctx.beginPath(); ctx.arc(cx + s * 0.26, cy - s * 0.16, s * 0.04, 0, Math.PI * 2); ctx.fill()
        } else if (kind === "games") {
            // d-pad cross in a rounded grip
            ctx.beginPath()
            if (ctx.roundRect) ctx.roundRect(cx - s * 0.42, cy - s * 0.26, s * 0.84, s * 0.52, s * 0.20)
            else ctx.rect(cx - s * 0.42, cy - s * 0.26, s * 0.84, s * 0.52)
            ctx.stroke()
            ctx.fillRect(cx - s * 0.26 - s * 0.05, cy - s * 0.05, s * 0.30, s * 0.10)
            ctx.fillRect(cx - s * 0.11, cy - s * 0.20, s * 0.10, s * 0.40)
            ctx.beginPath(); ctx.arc(cx + s * 0.22, cy - s * 0.08, s * 0.07, 0, Math.PI * 2); ctx.fill()
            ctx.beginPath(); ctx.arc(cx + s * 0.32, cy + s * 0.08, s * 0.07, 0, Math.PI * 2); ctx.fill()
        } else {
            // search / unknown: magnifier
            ctx.beginPath(); ctx.arc(cx - s * 0.06, cy - s * 0.06, s * 0.24, 0, Math.PI * 2); ctx.stroke()
            ctx.beginPath()
            ctx.moveTo(cx + s * 0.12, cy + s * 0.12)
            ctx.lineTo(cx + s * 0.34, cy + s * 0.34)
            ctx.stroke()
        }
        ctx.restore()
    }

    // =========================================================================
    // BOOTSTRAP: hand the platform's real location policy to the weather
    // service (pinned city wins; empty + location services off = honest
    // "nocity" instead of a guessed coordinate).
    // =========================================================================
    Component.onCompleted: {
        if (VoltraDaemon.weather)
            VoltraDaemon.weather.setLocationPreferences(OOBE.locationServices,
                                                        OOBE.weatherCity)
    }

    // =========================================================================
    // KEYBOARD SHORTCUTS
    // =========================================================================
    // Every line here is a real action against the shell surface listed in
    // the comment. Nothing keys into a stub.
    Keys.onPressed: (event) => {
        if (event.key === Qt.Key_Meta) {
            isAppLauncherOpen = !isAppLauncherOpen
            if (isAppLauncherOpen) isXakAIOpen = false
        }
        if (event.key === Qt.Key_Escape) {
            // Esc: one real surface closes per press, frontmost first.
            if (!edgeBack()) {
                isAppLauncherOpen = false
                isXakAIOpen = false
            }
        }

        // --- Alt+Tab: the shell's own switcher overlay. Tab cycles while
        // held, releasing Alt commits the selection (Keys.onReleased below).
        if (event.key === Qt.Key_Tab && (event.modifiers & Qt.AltModifier)) {
            if (altTabOverlay.visible)
                altTabOverlay.advance((event.modifiers & Qt.ShiftModifier) ? -1 : 1)
            else {
                rebuildAltTabEntries()
                altTabOverlay.present()
            }
            event.accepted = true
            return
        }

        // --- Ctrl+F: maximise / restore the focused shell window (own-frame
        // QWindow apps get the real Window.Maximized swap instead).
        if (event.key === Qt.Key_F && event.modifiers & Qt.ControlModifier) {
            if (focusedWindow && focusedWindow.minimized !== undefined) {
                if (focusedWindow.maximized)
                    focusedWindow.restoreFromMaximized()
                else
                    focusedWindow.maximize()
            } else if (focusedWindow && focusedWindow.visibility !== undefined) {
                focusedWindow.visibility = focusedWindow.visibility === Window.Maximized
                                           ? Window.Windowed : Window.Maximized
            }
            event.accepted = true
            return
        }
        if (event.key === Qt.Key_T && event.modifiers & Qt.ControlModifier) {
            // Open new terminal (the real QML window, via the launcher)
            desktop.launchApplication("qrc:/Apps/Terminal/Terminal.qml", "Terminal", "code", "#0F0")
            event.accepted = true
            return
        }
        if (event.key === Qt.Key_W && event.modifiers & Qt.ControlModifier) {
            // Close active window: real close on both window kinds.
            if (focusedWindow && focusedWindow.minimized !== undefined)
                focusedWindow.closeWindow()
            else if (focusedWindow && typeof focusedWindow.close === "function")
                focusedWindow.close()
            event.accepted = true
            return
        }
        if (event.key === Qt.Key_L && event.modifiers & Qt.ControlModifier) {
            // Lock screen: the platform's real lock contract.
            isAppLauncherOpen = false
            isXakAIOpen = false
            edgeBack()
            OOBE.lockNow()
            event.accepted = true
            return
        }

        // --- Space: Quick Look on the real Files selection.
        if (event.key === Qt.Key_Space && event.modifiers === Qt.NoModifier) {
            toggleQuickLook()
            event.accepted = true
            return
        }

        // --- Ctrl+Shift+C: Console Mode dashboard.
        if (event.key === Qt.Key_C && event.modifiers & (Qt.ControlModifier | Qt.ShiftModifier)) {
            if (consoleDash.visible)
                consoleDash.dismiss()
            else
                consoleDash.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Alt+1..4: switch workspaces outright.
        // --- Ctrl+Shift+1..4: move the focused window to that workspace.
        if (event.key >= Qt.Key_1 && event.key <= Qt.Key_4) {
            var wsIndex = event.key - Qt.Key_1
            if (event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
                switchWorkspace(wsIndex)
                event.accepted = true
                return
            }
            if (event.modifiers & (Qt.ControlModifier | Qt.ShiftModifier)) {
                moveFocusedWindowToWorkspace(wsIndex)
                event.accepted = true
                return
            }
        }

        // --- Ctrl+Alt+D: Display & Power (adaptive refresh / Turbo / Travel).
        if (event.key === Qt.Key_D && event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            if (displayPowerPanel.visible)
                displayPowerPanel.dismiss()
            else
                displayPowerPanel.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Alt+V: Secure Folder.
        if (event.key === Qt.Key_V && event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            if (secureFolderPanel.visible)
                secureFolderPanel.dismiss()
            else
                secureFolderPanel.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Alt+N: Notification Centre (full centre, not the toast).
        if (event.key === Qt.Key_N && event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            if (notificationCentre.visible)
                notificationCentre.dismiss()
            else
                notificationCentre.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Alt+K: Control Centre quick-action grid.
        if (event.key === Qt.Key_K && event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            if (controlCentre.visible)
                controlCentre.dismiss()
            else
                controlCentre.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Alt+A: Live Activities panel.
        if (event.key === Qt.Key_A && event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            if (liveActivitiesPanel.visible)
                liveActivitiesPanel.dismiss()
            else
                liveActivitiesPanel.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Alt+W: the four-workspace overview.
        if (event.key === Qt.Key_W && event.modifiers & (Qt.ControlModifier | Qt.AltModifier)) {
            if (workspacesPane.visible)
                workspacesPane.dismiss()
            else
                workspacesPane.present()
            event.accepted = true
            return
        }

        // --- Ctrl+Shift+S: Smart Snap layout picker for the focused window.
        if (event.key === Qt.Key_S && event.modifiers & (Qt.ControlModifier | Qt.ShiftModifier)) {
            if (!snapLayoutsPanel.visible) {
                if (focusedWindow && focusedWindow.minimized !== undefined) {
                    hideSnapGhost()
                    snapLayoutsPanel.present()
                } else {
                    globalNotification.showNotification("Smart Snap",
                                                        "focus a shell window first - own-frame windows keep their own layout")
                }
            } else {
                snapLayoutsPanel.dismiss()
            }
            event.accepted = true
            return
        }

        if (event.key === Qt.Key_F5) {
            // Refresh: real refresh surfaces - a genuine weather re-fetch and
            // a full Alt+Tab registry rebuild.
            if (VoltraDaemon.weather)
                weatherLocationCycle()
            rebuildAltTabEntries()
            event.accepted = true
            return
        }
        if (event.key === Qt.Key_F11) {
            // Fullscreen: the desktop window itself, real visibility swap.
            desktop.visibility = desktop.visibility === Window.FullScreen
                                 ? Window.Windowed : Window.FullScreen
            event.accepted = true
            return
        }
    }

    Keys.onReleased: (event) => {
        // Alt release ends the Alt+Tab hold with a real commit.
        if (event.key === Qt.Key_Alt && altTabOverlay.visible) {
            altTabOverlay.commit()
            event.accepted = true
        }
    }
}
