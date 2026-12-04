import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import Qt5Compat.GraphicalEffects
import "WorldData.js" as WorldData
import "WorldMap.js" as WorldMap

// ---------------------------------------------------------------------------
// Screen 2 — Language & region
//
// Left half: a REAL world map — the embedded Natural Earth 110m borders are
// decoded and projected on a Canvas, every country the picker offers is
// highlighted, and clicking one selects its language (point-in-polygon, no
// dot grid). The IP geolocation pin from OOBEManager is drawn at its true
// coordinates. Below the map sits the manual picker: live search, region
// categories and one card per language with its real flag.
//
// Right half: the choice summary (big flag, names), the detected-region
// card with re-detect, and the Continue button.
// ---------------------------------------------------------------------------
Item {
    id: root

    // Live translation helper: reading OOBE.lang registers a binding
    // dependency, so picking a language anywhere in setup repaints this page.
    function tr(key, fallback) {
        var lang = OOBE.lang
        return OOBE.T(key, fallback)
    }

    width: 1920
    height: 1080

    // Projection frame: the canvas is 940 wide; the cropped latitude window
    // (84N..58S = 142°) makes the drawn map 371 tall, centered with a pad.
    readonly property int mapW: 940
    readonly property int mapH: 371
    readonly property int mapPadY: 12

    property string selectedTag: OOBE.languageTag.length > 0 ? OOBE.languageTag : "en-US"
    property string searchText: ""
    property string filter: "all"
    property string hoveredCC: ""

    // Decoded world (filled once by the canvas when it first paints).
    property var worldMap: ({ list: [], byCC: {} })
    property bool mapReady: false

    readonly property var languages: [
        { tag: "en-US", name: "English (United States)", native: "English", region: "americas", cc: "us" },
        { tag: "en-GB", name: "English (United Kingdom)", native: "English", region: "europe", cc: "gb" },
        { tag: "ga-IE", name: "Gaeilge (Éire)", native: "Gaeilge", region: "europe", cc: "ie" },
        { tag: "es-ES", name: "Español (España)", native: "Español", region: "americas", cc: "es" },
        { tag: "es-MX", name: "Español (México)", native: "Español", region: "americas", cc: "mx" },
        { tag: "pt-BR", name: "Português (Brasil)", native: "Português", region: "americas", cc: "br" },
        { tag: "fr-FR", name: "Français (France)", native: "Français", region: "europe", cc: "fr" },
        { tag: "de-DE", name: "Deutsch (Deutschland)", native: "Deutsch", region: "europe", cc: "de" },
        { tag: "it-IT", name: "Italiano (Italia)", native: "Italiano", region: "europe", cc: "it" },
        { tag: "nl-NL", name: "Nederlands (Nederland)", native: "Nederlands", region: "europe", cc: "nl" },
        { tag: "pl-PL", name: "Polski (Polska)", native: "Polski", region: "europe", cc: "pl" },
        { tag: "sv-SE", name: "Svenska (Sverige)", native: "Svenska", region: "europe", cc: "se" },
        { tag: "nb-NO", name: "Norsk (Norge)", native: "Norsk", region: "europe", cc: "no" },
        { tag: "da-DK", name: "Dansk (Danmark)", native: "Dansk", region: "europe", cc: "dk" },
        { tag: "fi-FI", name: "Suomi (Suomi)", native: "Suomi", region: "europe", cc: "fi" },
        { tag: "cs-CZ", name: "Čeština (Česko)", native: "Čeština", region: "europe", cc: "cz" },
        { tag: "hu-HU", name: "Magyar (Magyarország)", native: "Magyar", region: "europe", cc: "hu" },
        { tag: "ro-RO", name: "Română (România)", native: "Română", region: "europe", cc: "ro" },
        { tag: "el-GR", name: "Ελληνικά (Ελλάδα)", native: "Ελληνικά", region: "europe", cc: "gr" },
        { tag: "uk-UA", name: "Українська (Україна)", native: "Українська", region: "europe", cc: "ua" },
        { tag: "ru-RU", name: "Русский (Россия)", native: "Русский", region: "europe", cc: "ru" },
        { tag: "tr-TR", name: "Türkçe (Türkiye)", native: "Türkçe", region: "middleeast", cc: "tr" },
        { tag: "ar-SA", name: "العربية (السعودية)", native: "العربية", region: "middleeast", cc: "sa" },
        { tag: "he-IL", name: "עברית (ישראל)", native: "עברית", region: "middleeast", cc: "il" },
        { tag: "fa-IR", name: "فارسی (ایران)", native: "فارسی", region: "middleeast", cc: "ir" },
        { tag: "hi-IN", name: "हिन्दी (भारत)", native: "हिन्दी", region: "asia", cc: "in" },
        { tag: "bn-BD", name: "বাংলা (বাংলাদেশ)", native: "বাংলা", region: "asia", cc: "bd" },
        { tag: "ja-JP", name: "日本語 (日本)", native: "日本語", region: "asia", cc: "jp" },
        { tag: "ko-KR", name: "한국어 (대한민국)", native: "한국어", region: "asia", cc: "kr" },
        { tag: "zh-CN", name: "中文 (简体)", native: "中文", region: "asia", cc: "cn" },
        { tag: "zh-TW", name: "中文 (繁體)", native: "中文", region: "asia", cc: "tw" },
        { tag: "vi-VN", name: "Tiếng Việt (Việt Nam)", native: "Tiếng Việt", region: "asia", cc: "vn" },
        { tag: "th-TH", name: "ไทย (ประเทศไทย)", native: "ไทย", region: "asia", cc: "th" },
        { tag: "id-ID", name: "Bahasa Indonesia", native: "Bahasa Indonesia", region: "asia", cc: "id" },
        { tag: "ms-MY", name: "Bahasa Melayu", native: "Bahasa Melayu", region: "asia", cc: "my" },
        { tag: "fil-PH", name: "Filipino (Pilipinas)", native: "Filipino", region: "asia", cc: "ph" },
        { tag: "sw-KE", name: "Kiswahili (Kenya)", native: "Kiswahili", region: "africa", cc: "ke" },
        { tag: "af-ZA", name: "Afrikaans (Suid-Afrika)", native: "Afrikaans", region: "africa", cc: "za" },
        { tag: "am-ET", name: "አማርኛ (ኢትዮጵያ)", native: "አማርኛ", region: "africa", cc: "et" },
        { tag: "yo-NG", name: "Yorùbá (Nigeria)", native: "Yorùbá", region: "africa", cc: "ng" },
        { tag: "en-AU", name: "English (Australia)", native: "English", region: "oceania", cc: "au" },
        { tag: "en-NZ", name: "English (New Zealand)", native: "English", region: "oceania", cc: "nz" },
        { tag: "mi-NZ", name: "Te Reo Māori", native: "Te Reo Māori", region: "oceania", cc: "nz" }
    ]

    readonly property var categories: [
        { key: "all",        label: root.tr("oobe.lang.catAll", "All") },
        { key: "americas",   label: root.tr("oobe.lang.catAmericas", "Americas") },
        { key: "europe",     label: root.tr("oobe.lang.catEurope", "Europe") },
        { key: "middleeast", label: root.tr("oobe.lang.catMiddleEast", "Middle East") },
        { key: "asia",       label: root.tr("oobe.lang.catAsia", "Asia") },
        { key: "africa",     label: root.tr("oobe.lang.catAfrica", "Africa") },
        { key: "oceania",    label: root.tr("oobe.lang.catOceania", "Oceania") }
    ]

    function visibleLanguages() {
        var out = []
        var q = searchText.toLowerCase().trim()
        for (var i = 0; i < languages.length; i++) {
            var L = languages[i]
            if (filter !== "all" && L.region !== filter)
                continue
            if (q.length > 0 && L.name.toLowerCase().indexOf(q) < 0
                    && L.native.toLowerCase().indexOf(q) < 0
                    && L.tag.toLowerCase().indexOf(q) < 0)
                continue
            out.push(L)
        }
        return out
    }

    function langForCC(cc) {
        for (var i = 0; i < languages.length; i++)
            if (languages[i].cc === cc)
                return languages[i]
        return null
    }

    function langForTag(tag) {
        for (var i = 0; i < languages.length; i++)
            if (languages[i].tag === tag)
                return languages[i]
        return null
    }

    function selectLanguage(tag) {
        var L = langForTag(tag)
        if (!L)
            return
        selectedTag = tag
        OOBE.chooseLanguage(L.tag, L.name)
        mapCanvas.requestPaint()
    }

    function flagSource(cc) {
        return "qrc:/VoltraOS/Setup/Assets/flags/" + cc + ".png"
    }

    readonly property var selectedLang: langForTag(selectedTag)
    readonly property string selectedCC: selectedLang ? selectedLang.cc : ""

    // =====================================================================
    // Header
    // =====================================================================
    Column {
        x: 90; y: 64
        spacing: 8
        Text {
            text: root.tr("oobe.lang.title", "Language & region")
            font.family: "Syne"
            font.pixelSize: 52
            font.weight: Font.Bold
            color: mainWindow.cText
        }
        Text {
            text: root.tr("oobe.lang.subtitle", "Pick on the map or search below — we found you on the world already.")
            font.pixelSize: 19
            color: mainWindow.cText2
        }
    }

    // =====================================================================
    // LEFT — map card
    // =====================================================================
    Rectangle {
        id: mapCard
        x: 90; y: 186
        width: 980; height: 486
        radius: 26
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        // ---- geolocation row -------------------------------------------
        RowLayout {
            id: geoRow
            anchors {
                top: parent.top; topMargin: 18
                left: parent.left; leftMargin: 24
                right: parent.right; rightMargin: 24
            }
            height: 52
            spacing: 14

            Rectangle {
                width: 44; height: 44; radius: 22
                color: OOBE.regionIp.length > 0 ? "#1e16a34a" : "#1ed97706"
                Icon {
                    anchors.centerIn: parent
                    name: OOBE.regionDetecting ? "spinner"
                          : (OOBE.regionIp.length > 0 ? "globe" : "pin")
                    pixelSize: 22
                    color: OOBE.regionIp.length > 0 ? mainWindow.cSuccess : mainWindow.cWarn
                }
                RotationAnimation on rotation {
                    running: OOBE.regionDetecting
                    loops: Animation.Infinite
                    from: 0; to: 360; duration: 1600
                }
            }

            Column {
                Layout.fillWidth: true
                spacing: 2
                Text {
                    text: OOBE.regionDetecting
                          ? root.tr("oobe.lang.locating", "Locating from your network…")
                          : (OOBE.regionIp.length > 0
                             ? (OOBE.regionCity.length > 0 ? OOBE.regionCity + ", " : "")
                               + (OOBE.regionCountry.length > 0 ? OOBE.regionCountry
                                                                : root.tr("oobe.lang.unknownRegion", "unknown region"))
                             : root.tr("oobe.lang.noRegion", "No region yet"))
                    font.pixelSize: 18
                    font.weight: Font.DemiBold
                    color: mainWindow.cText
                }
                Text {
                    text: OOBE.regionIp.length > 0
                          ? "IP " + OOBE.regionIp + "  ·  "
                            + (OOBE.timezoneTag.length > 0 ? OOBE.timezoneTag : root.tr("oobe.lang.tzPending", "timezone pending"))
                          : root.tr("oobe.lang.recheck", "Re-check when online")
                    font.pixelSize: 13
                    color: mainWindow.cMuted
                }
            }

            Rectangle {                       // re-detect pill
                width: reDetectRow.width + 30; height: 40; radius: 20
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder
                Row {
                    id: reDetectRow
                    anchors.centerIn: parent
                    spacing: 8
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "refresh"; pixelSize: 15; color: mainWindow.cAccent }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: root.tr("oobe.lang.redetect", "Re-detect")
                        font.pixelSize: 14
                        font.weight: Font.DemiBold
                        color: mainWindow.cAccent
                    }
                }
                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: OOBE.detectRegion()
                }
            }
        }

        // ---- the map itself --------------------------------------------
        Item {
            id: mapFrame
            anchors {
                top: geoRow.bottom; topMargin: 6
                left: parent.left; leftMargin: 20
            }
            width: root.mapW
            height: root.mapH + root.mapPadY * 2

            Canvas {
                id: mapCanvas
                anchors.fill: parent

                onPaint: {
                    var ctx = getContext("2d")
                    ctx.reset()
                    ctx.translate(0, root.mapPadY)

                    // decode once per page life
                    if (!root.mapReady) {
                        root.worldMap = WorldMap.decode(WorldData.topo, root.mapW, root.mapH)
                        root.mapReady = true
                    }
                    var m = root.worldMap

                    function paintCountry(country, fill) {
                        for (var p = 0; p < country.polys.length; p++) {
                            var rings = country.polys[p].rings
                            for (var r = 0; r < rings.length; r++) {
                                var ring = rings[r]
                                ctx.beginPath()
                                ctx.moveTo(ring[0][0], ring[0][1])
                                for (var i = 1; i < ring.length; i++)
                                    ctx.lineTo(ring[i][0], ring[i][1])
                                ctx.closePath()
                                if (r === 0) {
                                    ctx.fillStyle = fill
                                    ctx.fill()
                                }
                                ctx.strokeStyle = "#ffffff"
                                ctx.lineWidth = 0.7
                                ctx.stroke()
                            }
                        }
                    }

                    // land base
                    for (var c = 0; c < m.list.length; c++) {
                        var country = m.list[c]
                        if (!country.cc)
                            paintCountry(country, "#dbe3f3")
                    }
                    // selectable countries
                    for (var k = 0; k < m.list.length; k++) {
                        var sel = m.list[k]
                        if (sel.cc)
                            paintCountry(sel, sel.cc === root.selectedCC ? mainWindow.cAccent
                                         : (sel.cc === root.hoveredCC ? "#8fb0ee" : "#b9c9e8"))
                    }
                }
                Component.onCompleted: requestPaint()
            }

            // hover + click
            MouseArea {
                id: mapMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: root.hoveredCC.length > 0 ? Qt.PointingHandCursor : Qt.ArrowCursor
                onPositionChanged: function(mouse) {
                    var hit = root.mapReady
                              ? WorldMap.hitTest(root.worldMap, mouse.x, mouse.y - root.mapPadY)
                              : null
                    var cc = (hit && hit.cc) ? hit.cc : ""
                    if (cc !== root.hoveredCC) {
                        root.hoveredCC = cc
                        mapCanvas.requestPaint()
                    }
                    toolTip.x = Math.min(mouse.x + 18, root.mapW - 220)
                    toolTip.y = Math.max(4, mouse.y - 54)
                }
                onExited: {
                    if (root.hoveredCC.length > 0) {
                        root.hoveredCC = ""
                        mapCanvas.requestPaint()
                    }
                }
                onClicked: function(mouse) {
                    var hit = root.mapReady
                              ? WorldMap.hitTest(root.worldMap, mouse.x, mouse.y - root.mapPadY)
                              : null
                    if (hit && hit.cc) {
                        var L = root.langForCC(hit.cc)
                        if (L)
                            root.selectLanguage(L.tag)
                    }
                }
            }

            // hover tooltip
            Rectangle {
                id: toolTip
                visible: root.hoveredCC.length > 0
                width: tipText.implicitWidth + 28
                height: 40
                radius: 12
                color: mainWindow.cText
                opacity: 0.96
                Text {
                    id: tipText
                    anchors.centerIn: parent
                    text: {
                        var hit = root.langForCC(root.hoveredCC)
                        var country = root.mapReady ? root.worldMap.byCC[root.hoveredCC] : null
                        if (hit)
                            return hit.name
                        return country ? country.name : ""
                    }
                    font.pixelSize: 15
                    font.weight: Font.DemiBold
                    color: "white"
                }
            }

            // detected-location pin (real IP coordinates)
            Item {
                id: locPin
                visible: OOBE.regionLat !== 0 || OOBE.regionLon !== 0
                x: WorldMap.projectX(OOBE.regionLon, root.mapW) - 9
                y: WorldMap.projectY(OOBE.regionLat, root.mapH) + root.mapPadY - 9
                width: 18; height: 18

                Rectangle {              // pulse ring
                    anchors.centerIn: parent
                    width: 18; height: 18; radius: 9
                    color: "#002f6df6"
                    border.color: mainWindow.cAccent
                    border.width: 2
                    SequentialAnimation on scale {
                        loops: Animation.Infinite
                        NumberAnimation { to: 2.6; duration: 1200; easing.type: Easing.OutQuad }
                        NumberAnimation { to: 1.0; duration: 0 }
                    }
                    SequentialAnimation on opacity {
                        loops: Animation.Infinite
                        NumberAnimation { to: 0; duration: 1200; easing.type: Easing.OutQuad }
                        NumberAnimation { to: 1; duration: 0 }
                    }
                }
                Rectangle {
                    anchors.centerIn: parent
                    width: 10; height: 10; radius: 5
                    color: mainWindow.cAccent
                    border.color: "white"
                    border.width: 2
                }
            }
        }
    }

    // =====================================================================
    // LEFT — manual picker (bottom of the screen area, under the map)
    // =====================================================================
    Rectangle {
        id: pickerCard
        x: 90; y: 692
        width: 980; height: 330
        radius: 26
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        // search + categories row
        RowLayout {
            anchors {
                top: parent.top; topMargin: 20
                left: parent.left; leftMargin: 24
                right: parent.right; rightMargin: 24
            }
            height: 46
            spacing: 14

            Rectangle {                       // search field
                Layout.preferredWidth: 300
                Layout.preferredHeight: 46
                radius: 23
                color: mainWindow.cSurfaceAlt
                border.color: searchField.activeFocus ? mainWindow.cAccent : mainWindow.cBorder
                border.width: searchField.activeFocus ? 2 : 1

                Row {
                    anchors.centerIn: parent
                    spacing: 10
                    Icon { anchors.verticalCenter: parent.verticalCenter; name: "search"; pixelSize: 17; color: mainWindow.cMuted }
                    TextField {
                        id: searchField
                        width: 220
                        verticalAlignment: TextInput.AlignVCenter
                        background: Item { }
                        placeholderText: root.tr("oobe.lang.search", "Search languages…")
                        placeholderTextColor: mainWindow.cMuted
                        font.pixelSize: 16
                        color: mainWindow.cText
                        onTextChanged: root.searchText = text
                    }
                }
            }

            Row {                               // category chips
                spacing: 10
                Repeater {
                    model: root.categories
                    delegate: Rectangle {
                        width: chipLabel.implicitWidth + 30
                        height: 40
                        radius: 20
                        color: root.filter === modelData.key ? mainWindow.cAccent : mainWindow.cSurfaceAlt
                        border.color: root.filter === modelData.key ? mainWindow.cAccent : mainWindow.cBorder
                        Text {
                            id: chipLabel
                            anchors.centerIn: parent
                            text: modelData.label
                            font.pixelSize: 14
                            font.weight: Font.DemiBold
                            color: root.filter === modelData.key ? "white" : mainWindow.cText2
                        }
                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.filter = modelData.key
                        }
                    }
                }
            }
        }

        // language grid
        Flickable {
            id: langFlick
            anchors {
                top: parent.top; topMargin: 78
                left: parent.left; leftMargin: 24
                right: parent.right; rightMargin: 24
                bottom: parent.bottom; bottomMargin: 18
            }
            clip: true
            contentWidth: width
            contentHeight: langGrid.height
            flickableDirection: Flickable.VerticalFlick

            GridLayout {
                id: langGrid
                columns: 4
                columnSpacing: 12
                rowSpacing: 12
                width: langFlick.width

                Repeater {
                    model: root.visibleLanguages()

                    delegate: Rectangle {
                        Layout.preferredWidth: (langGrid.width - 36) / 4
                        Layout.preferredHeight: 78
                        radius: 16
                        color: modelData.tag === root.selectedTag ? "#142f6df6" : mainWindow.cSurfaceAlt
                        border.color: modelData.tag === root.selectedTag ? mainWindow.cAccent
                                      : (langHover.hovered ? "#b9c9e8" : mainWindow.cBorder)
                        border.width: modelData.tag === root.selectedTag ? 2 : 1

                        HoverHandler { id: langHover }

                        Row {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.left: parent.left
                            anchors.leftMargin: 16
                            spacing: 12

                            Rectangle {       // flag frame
                                width: 46; height: 34; radius: 6
                                color: "white"
                                border.color: mainWindow.cBorder
                                border.width: 1
                                clip: true
                                Image {
                                    anchors.fill: parent
                                    anchors.margins: 2
                                    source: root.flagSource(modelData.cc)
                                    fillMode: Image.PreserveAspectFit
                                    smooth: true
                                }
                            }
                            Column {
                                anchors.verticalCenter: parent.verticalCenter
                                spacing: 2
                                Text {
                                    text: modelData.name
                                    font.pixelSize: 14.5
                                    font.weight: Font.DemiBold
                                    color: mainWindow.cText
                                    elide: Text.ElideRight
                                    width: 158
                                }
                                Text {
                                    text: modelData.native + "  ·  " + modelData.tag
                                    font.pixelSize: 12
                                    color: mainWindow.cMuted
                                }
                            }
                        }

                        Icon {               // selected check
                            visible: modelData.tag === root.selectedTag
                            anchors.right: parent.right
                            anchors.rightMargin: 14
                            anchors.verticalCenter: parent.verticalCenter
                            name: "check"
                            pixelSize: 18
                            color: mainWindow.cAccent
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.selectLanguage(modelData.tag)
                        }
                    }
                }
            }
        }
    }

    // =====================================================================
    // RIGHT — summary, region card, actions
    // =====================================================================
    Rectangle {                               // choice summary
        x: 1130; y: 186
        width: 700; height: 400
        radius: 26
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        Column {
            anchors.centerIn: parent
            spacing: 18

            Rectangle {                       // big flag
                anchors.horizontalCenter: parent.horizontalCenter
                width: 148; height: 111; radius: 12
                color: "white"
                border.color: mainWindow.cBorder
                border.width: 1
                clip: true
                Image {
                    anchors.fill: parent
                    anchors.margins: 3
                    source: root.selectedLang ? root.flagSource(root.selectedLang.cc) : ""
                    fillMode: Image.PreserveAspectFit
                    smooth: true
                }
            }

            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                text: root.selectedLang ? root.selectedLang.name : "—"
                font.family: "Syne"
                font.pixelSize: 34
                font.weight: Font.Bold
                color: mainWindow.cText
            }
            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                text: root.selectedLang ? root.selectedLang.native : ""
                font.pixelSize: 20
                color: mainWindow.cText2
            }
            Rectangle {                       // tag pill
                anchors.horizontalCenter: parent.horizontalCenter
                width: tagText.width + 34; height: 38; radius: 19
                color: mainWindow.cSurfaceAlt
                border.color: mainWindow.cBorder
                Text {
                    id: tagText
                    anchors.centerIn: parent
                    text: root.selectedTag
                    font.pixelSize: 16
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1
                    color: mainWindow.cAccent
                }
            }
        }
    }

    Rectangle {                               // detected-region card
        x: 1130; y: 610
        width: 700; height: 150
        radius: 26
        color: mainWindow.cSurface
        border.color: mainWindow.cBorder
        border.width: 1

        Row {
            anchors.verticalCenter: parent.verticalCenter
            anchors.left: parent.left
            anchors.leftMargin: 26
            spacing: 18

            Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: 56; height: 56; radius: 28
                color: "#142f6df6"
                Icon { anchors.centerIn: parent; name: "pin"; pixelSize: 26; color: mainWindow.cAccent }
            }
            Column {
                anchors.verticalCenter: parent.verticalCenter
                spacing: 4
                Text {
                    text: root.tr("oobe.lang.detected", "Detected region")
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                    font.letterSpacing: 1
                    color: mainWindow.cMuted
                }
                Text {
                    text: OOBE.regionDetecting
                          ? root.tr("oobe.lang.locating", "Locating from your network…")
                          : (OOBE.regionIp.length > 0
                             ? (OOBE.regionCity.length > 0 ? OOBE.regionCity + ", " : "")
                               + OOBE.regionCountry
                             : root.tr("oobe.lang.noRegion", "No region yet"))
                    font.pixelSize: 21
                    font.weight: Font.DemiBold
                    color: mainWindow.cText
                }
                Text {
                    text: OOBE.regionIp.length > 0
                          ? root.tr("oobe.lang.willSet", "Timezone and keyboard will follow this region")
                          : root.tr("oobe.lang.willSetOffline", "You can pick everything manually below")
                    font.pixelSize: 14
                    color: mainWindow.cMuted
                }
            }
        }
    }

    // ---- Continue (centre right) ------------------------------------------
    Rectangle {
        id: continueBtn
        x: 1280; y: 820
        width: 400; height: 92
        radius: 26
        gradient: Gradient {
            GradientStop { position: 0.0; color: mainWindow.cAccent }
            GradientStop { position: 1.0; color: mainWindow.cAccent2 }
        }

        Row {
            anchors.centerIn: parent
            spacing: 14
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.common.continue", "Continue")
                font.pixelSize: 25
                font.weight: Font.Bold
                color: "white"
            }
            Icon {
                anchors.verticalCenter: parent.verticalCenter
                name: "arrow-right"
                pixelSize: 24
                color: "white"
            }
        }

        HoverHandler {
            onHoveredChanged: if (hovered) continueBtn.scale = 1.03
                               else continueBtn.scale = 1.0
        }
        TapHandler {
            onTapped: {
                // commit the choice even if the user never tapped a card
                if (root.selectedLang)
                    OOBE.chooseLanguage(root.selectedLang.tag, root.selectedLang.name)
                stackView.push("NetworkPage.qml")
            }
            onPressedChanged: continueBtn.scale = pressed ? 0.97 : 1.0
        }
        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutQuad } }
    }

    // ---- Back -------------------------------------------------------------
    Rectangle {
        x: 1405; y: 940
        width: 150; height: 54
        radius: 18
        color: backButtonHover.hovered ? mainWindow.cSurfaceAlt : mainWindow.cSurface
        border.color: mainWindow.cBorder
        HoverHandler { id: backButtonHover }
        Row {
            anchors.centerIn: parent
            spacing: 8
            Icon { anchors.verticalCenter: parent.verticalCenter; name: "arrow-left"; pixelSize: 17; color: mainWindow.cText2 }
            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.tr("oobe.common.back", "Back")
                font.pixelSize: 17
                font.weight: Font.DemiBold
                color: mainWindow.cText2
            }
        }
        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: stackView.pop()
        }
    }

    // =====================================================================
    // Lifecycle: ask for the real geolocation and honour the stored pick.
    // =====================================================================
    Component.onCompleted: {
        OOBE.detectRegion()
        if (selectedLang)
            OOBE.chooseLanguage(selectedLang.tag, selectedLang.name)
    }
}
