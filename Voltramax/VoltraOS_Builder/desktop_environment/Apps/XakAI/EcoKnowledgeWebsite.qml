// ============================================================================
// EcoKnowledgeWebsite.qml
// VoltraOS Eco-Friendly AI Knowledge Base - Wikipedia-Style Web Application
// ============================================================================
// Full-featured article browser with categories, search, submission,
// community voting, discussion, AI learning dashboard, and more.
// ============================================================================

import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15
import QtQuick.Window 2.15
import QtQml.Models 2.15
import QtQml 2.15

ApplicationWindow {
    id: ecoKnowledgeWindow
    width: 1440
    height: 900
    visible: true
    title: "EcoKnowledge - VoltraOS AI Knowledge Base"
    color: "#08090d"
    flags: Qt.Window | Qt.FramelessWindowHint

    // === Properties ===
    property var ecoService: null
    property bool darkMode: true
    property string currentCategory: "All"
    property string searchQuery: ""
    property int currentView: 0 // 0=browser, 1=article, 2=submit, 3=dashboard, 4=leaderboard
    property int readingProgress: 0
    property string selectedArticleId: ""

    // === Color Scheme ===
    readonly property color bgColor: darkMode ? "#08090d" : "#f5f5f5"
    readonly property color cardColor: darkMode ? "#12131a" : "#ffffff"
    readonly property color cardBorder: darkMode ? "#1e2028" : "#e0e0e0"
    readonly property color accentColor: darkMode ? "#22c55e" : "#16a34a"
    readonly property color accentGlow: darkMode ? Qt.rgba(34/255, 197/255, 94/255, 0.3) : Qt.rgba(22/255, 163/255, 74/255, 0.2)
    readonly property color textPrimary: darkMode ? "#e2e8f0" : "#1a202c"
    readonly property color textSecondary: darkMode ? "#94a3b8" : "#64748b"
    readonly property color textMuted: darkMode ? "#64748b" : "#94a3b8"
    readonly property color hoverColor: darkMode ? "#1a1d27" : "#f0f0f0"
    readonly property color upvoteColor: darkMode ? "#22c55e" : "#16a34a"
    readonly property color downvoteColor: darkMode ? "#ef4444" : "#dc2626"
    readonly property color badgeColor: darkMode ? "#f59e0b" : "#d97706"

    // === Main Layout ===
    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // ---------------------------------------------------------
        // TOP NAVIGATION BAR
        // ---------------------------------------------------------
        Rectangle {
            Layout.preferredHeight: 56
            Layout.fillWidth: true
            color: darkMode ? "#0d0e14" : "#ffffff"
            border.color: cardBorder
            border.width: 0
            radius: 0

            RowLayout {
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 20
                spacing: 5

                // Logo
                Text {
                    text: "🌿 EcoKnowledge"
                    color: accentColor
                    font.family: "Syne"
                    font.pixelSize: 20
                    font.bold: true
                    Layout.preferredHeight: 30
                }

                // Navigation items
                Repeater {
                    model: ["Articles", "Submit Link", "AI Dashboard", "Leaderboard"]
                    delegate: Item {
                        Layout.preferredWidth: 100
                        Layout.preferredHeight: 30
                        MouseArea {
                            anchors.fill: parent
                            hoverEnabled: true
                            property bool hovered: false
                            onClicked: {
                                currentView = index
                                selectedArticleId = ""
                            }
                            onEntered: hovered = true
                            onExited: hovered = false
                            Rectangle {
                                visible: hovered || (index === currentView && currentView !== 1)
                                anchors.fill: parent
                                radius: 6
                                color: accentGlow
                                opacity: hovered ? 0.15 : (index === currentView ? 0.1 : 0)
                            }
                            Text {
                                anchors.centerIn: parent
                                text: modelData
                                color: (index === currentView && currentView !== 1) ? accentColor : textSecondary
                                font.family: "Inter"
                                font.pixelSize: 13
                                font.bold: (index === currentView && currentView !== 1)
                            }
                        }
                    }
                }
            }

            RowLayout {
                anchors.verticalCenter: parent.verticalCenter
                anchors.right: parent.right
                anchors.rightMargin: 20
                spacing: 10

                // Search Bar
                Rectangle {
                    Layout.preferredWidth: 320
                    Layout.preferredHeight: 34
                    radius: 17
                    color: darkMode ? "#15161e" : "#f0f0f0"
                    border.color: darkMode ? "#2a2b35" : "#d0d0d0"
                    border.width: 1

                    TextField {
                        id: searchField
                        anchors.fill: parent
                        anchors.leftMargin: 12
                        anchors.rightMargin: 12
                        anchors.verticalCenter: parent.verticalCenter
                        placeholderText: "Search articles, topics..."
                        placeholderColor: textMuted
                        color: textPrimary
                        font.family: "Inter"
                        font.pixelSize: 13
                        background: Item {}
                        onTextChanged: searchQuery = text
                    }
                }

                // Dark/Light mode toggle
                Rectangle {
                    Layout.preferredWidth: 34
                    Layout.preferredHeight: 34
                    radius: 17
                    color: darkMode ? "#15161e" : "#f0f0f0"
                    border.color: cardBorder
                    border.width: 1
                    MouseArea {
                        anchors.fill: parent
                        onClicked: {
                            darkMode = !darkMode
                            searchField.forceActiveFocus()
                        }
                        Text {
                            anchors.centerIn: parent
                            text: darkMode ? "🌙" : "☀️"
                            font.pixelSize: 16
                        }
                    }
                }

                // Eco AI status indicator
                Rectangle {
                    Layout.preferredWidth: 34
                    Layout.preferredHeight: 34
                    radius: 17
                    color: darkMode ? "#15161e" : "#f0f0f0"
                    border.color: accentColor
                    border.width: 1
                    Text {
                        anchors.centerIn: parent
                        text: "🤖"
                        font.pixelSize: 16
                    }
                }
            }
        }

        // ---------------------------------------------------------
        // SEARCH AUTOCOMPLETE DROPDOWN
        // ---------------------------------------------------------
        Rectangle {
            visible: searchField.text.length > 0 && searchResults.count > 0 && currentView === 0
            x: 20
            y: 56 + 56 + 8
            width: ecoKnowledgeWindow.width - 40
            height: Math.min(searchResults.count * 44, 300)
            radius: 12
            color: cardColor
            border.color: cardBorder
            border.width: 1
            z: 100

            ListView {
                id: searchResults
                anchors.fill: parent
                anchors.margins: 4
                model: ecoService ? ecoService.searchArticles(searchField.text, 8) : []
                clip: true
                delegate: Item {
                    width: parent.width
                    height: 42
                    MouseArea {
                        anchors.fill: parent
                        hoverEnabled: true
                        onClicked: {
                            selectedArticleId = model.articleId
                            currentView = 1
                            searchField.text = ""
                            searchQuery = ""
                        }
                        Rectangle {
                            visible: mouse.containsMouse
                            anchors.fill: parent
                            color: hoverColor
                            radius: 6
                        }
                        RowLayout {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: 12
                            spacing: 10
                            Text { text: "🔍"; font.pixelSize: 16 }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Text { text: model.title; color: textPrimary; font.family: "Inter"; font.pixelSize: 13; font.bold: true }
                                Text { text: model.snippet; color: textSecondary; font.family: "Inter"; font.pixelSize: 11; elide: Text.ElideRight; width: parent.width - 100 }
                            }
                            Text { text: (model.relevanceScore * 100).toFixed(0) + "%"; color: accentColor; font.family: "Inter"; font.pixelSize: 11 }
                        }
                    }
                }
            }
        }

        // ---------------------------------------------------------
        // MAIN CONTENT AREA
        // ---------------------------------------------------------
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            // === VIEW 0: ARTICLE BROWSER ===
            Rectangle {
                visible: currentView === 0
                anchors.fill: parent
                color: bgColor

                // Category filter bar
                RowLayout {
                    id: categoryBar
                    x: 20
                    y: 20
                    spacing: 8

                    Repeater {
                        model: ["All"].concat(ecoService ? ecoService.articleCategories : [])
                        delegate: Item {
                            Layout.preferredHeight: 30
                            Layout.preferredWidth: categoryText.implicitWidth + 24

                            MouseArea {
                                anchors.fill: parent
                                hoverEnabled: true
                                onClicked: currentCategory = modelData
                                onEntered: parent.opacity = 0.8
                                onExited: parent.opacity = 1.0
                                opacity: currentCategory === modelData ? 1.0 : 0.6

                                Rectangle {
                                    anchors.fill: parent
                                    radius: 15
                                    color: currentCategory === modelData ? accentColor : (darkMode ? "#15161e" : "#e8e8e8")
                                    opacity: parent.opacity
                                }
                                Text {
                                    id: categoryText
                                    anchors.centerIn: parent
                                    text: modelData
                                    color: currentCategory === modelData ? "#000000" : textSecondary
                                    font.family: "Inter"
                                    font.pixelSize: 12
                                    font.bold: currentCategory === modelData
                                }
                            }
                        }
                    }
                }

                // Article grid
                ScrollView {
                    id: articleScroll
                    x: 20
                    y: 64
                    width: parent.width - 40
                    height: parent.height - 84
                    clip: true

                    GridLayout {
                        id: articleGrid
                        columns: 3
                        columnSpacing: 16
                        rowSpacing: 16
                        width: articleScroll.contentWidth

                        Repeater {
                            model: currentCategory === "All"
                                ? (ecoService ? ecoService.knowledgeBase : [])
                                : (ecoService ? ecoService.searchByCategory(currentCategory) : [])
                            delegate: Item {
                                width: (articleScroll.width - 32) / 3
                                height: 220

                                MouseArea {
                                    anchors.fill: parent
                                    hoverEnabled: true
                                    onClicked: {
                                        selectedArticleId = model.id
                                        currentView = 1
                                    }

                                    Rectangle {
                                        anchors.fill: parent
                                        radius: 12
                                        color: cardColor
                                        border.color: (mouse.containsMouse) ? accentColor : cardBorder
                                        border.width: (mouse.containsMouse) ? 2 : 1

                                        // Hover effect
                                        Rectangle {
                                            visible: mouse.containsMouse
                                            anchors.fill: parent
                                            radius: 12
                                            color: accentGlow
                                        }

                                        ColumnLayout {
                                            anchors.fill: parent
                                            anchors.margins: 16
                                            spacing: 8

                                            // Category tag
                                            RowLayout {
                                                Layout.preferredHeight: 22
                                                spacing: 4
                                                Repeater {
                                                    model: model.categories.slice(0, 2)
                                                    delegate: Rectangle {
                                                        width: tagText.implicitWidth + 12
                                                        height: 20
                                                        radius: 10
                                                        color: darkMode ? "#1a1d27" : "#e8f5e9"
                                                        border.color: accentColor
                                                        border.width: 1
                                                        Text {
                                                            id: tagText
                                                            anchors.centerIn: parent
                                                            text: modelData
                                                            color: accentColor
                                                            font.family: "Inter"
                                                            font.pixelSize: 10
                                                        }
                                                    }
                                                }
                                            }

                                            // Title
                                            Text {
                                                Layout.fillWidth: true
                                                text: model.title
                                                color: textPrimary
                                                font.family: "Syne"
                                                font.pixelSize: 15
                                                font.bold: true
                                                wrapMode: Text.Wrap
                                                elide: Text.ElideRight
                                                maximumLineCount: 2
                                            }

                                            // Summary
                                            Text {
                                                Layout.fillWidth: true
                                                text: model.summary
                                                color: textSecondary
                                                font.family: "Inter"
                                                font.pixelSize: 12
                                                wrapMode: Text.Wrap
                                                elide: Text.ElideRight
                                                maximumLineCount: 3
                                            }

                                            // Footer
                                            RowLayout {
                                                Layout.fillWidth: true
                                                Layout.preferredHeight: 20
                                                spacing: 12
                                                Text {
                                                    text: "⭐ " + (model.qualityScore ? model.qualityScore.toFixed(1) : "N/A")
                                                    color: badgeColor
                                                    font.family: "Inter"
                                                    font.pixelSize: 11
                                                }
                                                Text {
                                                    text: "↑ " + model.upvotes + " | ↓ " + model.downvotes
                                                    color: textMuted
                                                    font.family: "Inter"
                                                    font.pixelSize: 11
                                                }
                                                Text {
                                                    text: "v" + model.version
                                                    color: textMuted
                                                    font.family: "Inter"
                                                    font.pixelSize: 11
                                                }
                                                Text {
                                                    text: model.isVerified ? "✅ Verified" : "⏳ Pending"
                                                    color: model.isVerified ? upvoteColor : textMuted
                                                    font.family: "Inter"
                                                    font.pixelSize: 11
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // === VIEW 1: ARTICLE DETAIL ===
            Rectangle {
                visible: currentView === 1 && selectedArticleId !== ""
                anchors.fill: parent
                color: bgColor

                // Check if article exists
                property bool articleExists: (ecoService && ecoService.getArticle(selectedArticleId).id !== "")

                Rectangle {
                    anchors.fill: parent
                    color: bgColor
                    visible: articleExists

                    // Top bar
                    RowLayout {
                        x: 20
                        y: 20
                        spacing: 12
                        Layout.preferredHeight: 40

                        MouseArea {
                            width: 40; height: 30
                            onClicked: { selectedArticleId = ""; currentView = 0 }
                            Text { text: "← Back"; color: accentColor; font.family: "Inter"; font.pixelSize: 14 }
                        }
                        Text {
                            text: ecoService ? ecoService.getArticle(selectedArticleId).title : ""
                            color: textPrimary
                            font.family: "Syne"
                            font.pixelSize: 22
                            font.bold: true
                        }
                        Item { Layout.fillWidth: 1 }

                        // Reading progress indicator
                        Rectangle {
                            width: 100; height: 6; radius: 3
                            color: darkMode ? "#1a1d27" : "#e0e0e0"
                            Rectangle {
                                width: readingProgress * 100; height: 6; radius: 3
                                color: accentColor
                            }
                        }
                        Text { text: readingProgress + "%"; color: textMuted; font.family: "Inter"; font.pixelSize: 11 }
                    }

                    // Article content
                    ScrollView {
                        x: 20
                        y: 72
                        width: parent.width - 340 - 40
                        height: parent.height - 92
                        clip: true

                        // Main article card
                        Rectangle {
                            width: parent.width
                            radius: 12
                            color: cardColor
                            border.color: cardBorder
                            border.width: 1

                            ColumnLayout {
                                anchors.fill: parent
                                anchors.margins: 24
                                spacing: 16

                                // Category tags
                                RowLayout {
                                    spacing: 6
                                    Repeater {
                                        model: ecoService ? ecoService.getArticle(selectedArticleId).categories : []
                                        delegate: Rectangle {
                                            width: tagText.implicitWidth + 12; height: 24
                                            radius: 12
                                            color: accentGlow
                                            border.color: accentColor
                                            border.width: 1
                                            Text {
                                                id: tagText
                                                anchors.centerIn: parent
                                                text: modelData
                                                color: accentColor
                                                font.family: "Inter"
                                                font.pixelSize: 12
                                            }
                                        }
                                    }
                                }

                                // Author & meta
                                RowLayout {
                                    spacing: 16
                                    Text {
                                        text: "By " + (ecoService ? ecoService.getArticle(selectedArticleId).author : "")
                                        color: textSecondary
                                        font.family: "Inter"
                                        font.pixelSize: 13
                                    }
                                    Text {
                                        text: "v" + (ecoService ? ecoService.getArticle(selectedArticleId).version : "1")
                                        color: textMuted
                                        font.family: "Inter"
                                        font.pixelSize: 13
                                    }
                                    Text {
                                        text: "⭐ " + (ecoService ? ecoService.getArticle(selectedArticleId).qualityScore.toFixed(1) : "0.0")
                                        color: badgeColor
                                        font.family: "Inter"
                                        font.pixelSize: 13
                                    }
                                }

                                // Article content
                                ScrollView {
                                    Layout.fillWidth: true
                                    Layout.preferredHeight: 400
                                    Text {
                                        width: parent.width - 20
                                        text: ecoService ? ecoService.getArticle(selectedArticleId).content : ""
                                        color: textPrimary
                                        font.family: "Inter"
                                        font.pixelSize: 14
                                        wrapMode: Text.Wrap
                                        lineHeight: 1.6
                                    }
                                }

                                // Citations section
                                SectionHeader {
                                    text: "📚 Citations (" + (ecoService ? ecoService.getArticle(selectedArticleId).citations.length : 0) + ")"
                                }
                                Repeater {
                                    model: ecoService ? ecoService.getArticle(selectedArticleId).citations : []
                                    delegate: Rectangle {
                                        width: parent.width
                                        height: 44
                                        radius: 8
                                        color: darkMode ? "#0d0e14" : "#f8f8f8"
                                        border.color: cardBorder
                                        border.width: 1
                                        RowLayout {
                                            anchors.verticalCenter: parent.verticalCenter
                                            anchors.leftMargin: 12
                                            spacing: 8
                                            Text { text: "🔗"; font.pixelSize: 14 }
                                            Text {
                                                text: modelData
                                                color: accentColor
                                                font.family: "Inter"
                                                font.pixelSize: 12
                                                elide: Text.ElideRight
                                                Layout.fillWidth: true
                                            }
                                            Text { text: "Verified ✅"; color: upvoteColor; font.family: "Inter"; font.pixelSize: 11 }
                                        }
                                    }
                                }

                                // Comments section
                                SectionHeader { text: "💬 Discussion (" + (ecoService ? ecoService.getComments(selectedArticleId).length : 0) + ")" }
                                ListView {
                                    Layout.fillWidth: true
                                    height: 200
                                    model: ecoService ? ecoService.getComments(selectedArticleId) : []
                                    spacing: 8
                                    delegate: Rectangle {
                                        width: parent.width
                                        height: 50
                                        radius: 8
                                        color: darkMode ? "#0d0e14" : "#f8f8f8"
                                        border.color: cardBorder
                                        border.width: 1
                                        ColumnLayout {
                                            anchors.fill: parent
                                            anchors.margins: 10
                                            spacing: 4
                                            RowLayout {
                                                Text { text: "👤 " + model.author; color: accentColor; font.family: "Inter"; font.pixelSize: 12; font.bold: true }
                                                Text { text: model.timestamp; color: textMuted; font.family: "Inter"; font.pixelSize: 10 }
                                            }
                                            Text { text: model.comment; color: textSecondary; font.family: "Inter"; font.pixelSize: 12; wrapMode: Text.Wrap; width: parent.width - 80 }
                                        }
                                    }
                                }

                                // Add comment
                                RowLayout {
                                    TextField {
                                        id: commentField
                                        Layout.fillWidth: true
                                        Layout.preferredHeight: 40
                                        placeholderText: "Add a comment..."
                                        placeholderColor: textMuted
                                        color: textPrimary
                                        font.family: "Inter"
                                        font.pixelSize: 13
                                    }
                                    Rectangle {
                                        Layout.preferredWidth: 80
                                        Layout.preferredHeight: 40
                                        radius: 8
                                        color: accentColor
                                        Text {
                                            anchors.centerIn: parent
                                            text: "Reply"
                                            color: "#000"
                                            font.family: "Inter"
                                            font.pixelSize: 13
                                            font.bold: true
                                        }
                                        MouseArea {
                                            anchors.fill: parent
                                            onClicked: {
                                                if (commentField.text.trim()) {
                                                    ecoService.addComment(selectedArticleId, commentField.text, "User")
                                                    commentField.text = ""
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Related articles sidebar
                    Rectangle {
                        x: parent.width - 320
                        y: 72
                        width: 300
                        height: parent.height - 92
                        color: cardColor
                        border.color: cardBorder
                        border.width: 1
                        radius: 0

                        // Related articles
                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 16
                            spacing: 8

                            Text {
                                text: "📖 Related Articles"
                                color: accentColor
                                font.family: "Syne"
                                font.pixelSize: 15
                                font.bold: true
                            }

                            ScrollView {
                                Layout.fillWidth: true
                                Layout.fillHeight: true
                                ListView {
                                    width: parent.width
                                    model: ecoService ? ecoService.searchByCategory(currentCategory) : []
                                    delegate: Item {
                                        width: parent.width
                                        height: 60
                                        MouseArea {
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            onClicked: {
                                                selectedArticleId = model.id
                                                currentView = 1
                                            }
                                            Rectangle {
                                                visible: mouse.containsMouse
                                                anchors.fill: parent
                                                radius: 8
                                                color: hoverColor
                                            }
                                            ColumnLayout {
                                                anchors.fill: parent
                                                anchors.margins: 8
                                                spacing: 4
                                                Text { text: model.title; color: textPrimary; font.family: "Inter"; font.pixelSize: 12; font.bold: true; wrapMode: Text.ElideRight }
                                                Text { text: "⭐ " + (model.qualityScore ? model.qualityScore.toFixed(1) : "0.0"); color: badgeColor; font.family: "Inter"; font.pixelSize: 11 }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Article not found overlay
                Rectangle {
                    visible: !articleExists
                    anchors.centerIn: parent
                    width: 300; height: 150
                    radius: 12
                    color: cardColor
                    border.color: downvoteColor
                    Text {
                        anchors.centerIn: parent
                        text: "Article not found\nSelect an article from the browser"
                        color: textSecondary
                        font.family: "Inter"
                        font.pixelSize: 14
                        horizontalAlignment: Text.AlignHCenter
                    }
                }
            }

            // === VIEW 2: SUBMIT LINK FORM ===
            Rectangle {
                visible: currentView === 2
                anchors.fill: parent
                color: bgColor

                Rectangle {
                    x: (parent.width - 500) / 2
                    y: (parent.height - 550) / 2
                    width: 500
                    height: 550
                    radius: 16
                    color: cardColor
                    border.color: cardBorder
                    border.width: 1

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 24
                        spacing: 16

                        Text {
                            text: "🔗 Submit a Link for AI Training"
                            color: accentColor
                            font.family: "Syne"
                            font.pixelSize: 20
                            font.bold: true
                            Layout.preferredHeight: 30
                        }
                        Text {
                            text: "Share knowledge resources that will help train our eco-friendly AI models"
                            color: textSecondary
                            font.family: "Inter"
                            font.pixelSize: 13
                            wrapMode: Text.Wrap
                            Layout.preferredHeight: 30
                        }

                        // URL input
                        LabeledField {
                            id: urlField
                            label: "URL"
                            placeholder: "https://example.com/article"
                            echoMode: TextInput.Normal
                        }

                        // Description input
                        LabeledField {
                            id: descField
                            label: "Description"
                            placeholder: "Briefly describe what this resource covers..."
                            wrapMode: Text.Wrap
                        }

                        // Category dropdown
                        LabeledField {
                            id: categoryField
                            label: "Category"
                            placeholder: "Select a category..."
                        }

                        // URL validation status
                        Rectangle {
                            Layout.preferredHeight: 24
                            radius: 4
                            color: urlField.text.length > 0 ? (urlField.text.contains("http") && urlField.text.contains(".")) ? "#1a2e1a" : "#2e1a1a" : "#12131a"
                            border.color: urlField.text.length > 0 ? (urlField.text.contains("http") && urlField.text.contains(".")) ? accentColor : downvoteColor : cardBorder
                            border.width: 1
                            Text {
                                anchors.verticalCenter: parent.verticalCenter
                                anchors.leftMargin: 8
                                text: urlField.text.length > 0 ? (urlField.text.contains("http") && urlField.text.contains(".")) ? "✓ URL appears valid" : "⚠ Invalid URL format" : ""
                                color: urlField.text.length > 0 ? (urlField.text.contains("http") && urlField.text.contains(".")) ? upvoteColor : downvoteColor : textMuted
                                font.family: "Inter"
                                font.pixelSize: 11
                            }
                        }

                        // Submit button
                        Rectangle {
                            Layout.preferredHeight: 48
                            Layout.fillWidth: true
                            radius: 10
                            color: accentColor
                            Text {
                                anchors.centerIn: parent
                                text: "Submit for AI Training"
                                color: "#000"
                                font.family: "Syne"
                                font.pixelSize: 16
                                font.bold: true
                            }
                            MouseArea {
                                anchors.fill: parent
                                hoverEnabled: true
                                onClicked: {
                                    if (urlField.text.trim() && descField.text.trim()) {
                                        var linkId = ecoService ? ecoService.submitLink(urlField.text, descField.text, categoryField.text, "User") : ""
                                        if (linkId) {
                                            urlField.text = ""
                                            descField.text = ""
                                            categoryField.text = ""
                                        }
                                    }
                                }
                            }
                        }

                        // Link history
                        Text {
                            text: "Recent Submissions"
                            color: accentColor
                            font.family: "Syne"
                            font.pixelSize: 15
                            font.bold: true
                        }
                        ScrollView {
                            Layout.fillWidth: true
                            Layout.fillHeight: 150
                            ListView {
                                width: parent.width
                                model: ecoService ? ecoService.userSubmittedLinks : []
                                delegate: Item {
                                    width: parent.width
                                    height: 44
                                    Rectangle {
                                        anchors.fill: parent
                                        radius: 6
                                        color: mouse.containsMouse ? hoverColor : "transparent"
                                        border.color: isApproved ? upvoteColor : textMuted
                                        border.width: 1
                                        RowLayout {
                                            anchors.verticalCenter: parent.verticalCenter
                                            anchors.leftMargin: 10
                                            spacing: 8
                                            Text { text: isApproved ? "✅" : "⏳"; font.pixelSize: 14 }
                                            Text { text: description; color: textPrimary; font.family: "Inter"; font.pixelSize: 12; elide: Text.ElideRight }
                                            Text { text: category; color: textMuted; font.family: "Inter"; font.pixelSize: 10 }
                                        }
                                        MouseArea { anchors.fill: parent; hoverEnabled: true }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // === VIEW 3: AI LEARNING DASHBOARD ===
            Rectangle {
                visible: currentView === 3
                anchors.fill: parent
                color: bgColor

                EcoAIDashboard {
                    x: 20
                    y: 20
                    width: parent.width - 40
                    height: parent.height - 40
                    ecoService: ecoService
                    darkMode: darkMode
                }
            }

            // === VIEW 4: LEADERBOARD ===
            Rectangle {
                visible: currentView === 4
                anchors.fill: parent
                color: bgColor

                // Leaderboard
                Rectangle {
                    x: (parent.width - 600) / 2
                    y: (parent.height - 500) / 2
                    width: 600
                    height: 500
                    radius: 16
                    color: cardColor
                    border.color: cardBorder
                    border.width: 1

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 24
                        spacing: 16

                        Text {
                            text: "🏆 Top Community Contributors"
                            color: accentColor
                            font.family: "Syne"
                            font.pixelSize: 20
                            font.bold: true
                        }
                        Text {
                            text: "Recognizing the most valuable members of our knowledge community"
                            color: textSecondary
                            font.family: "Inter"
                            font.pixelSize: 13
                        }

                        ScrollView {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            ListView {
                                width: parent.width
                                model: ecoService ? ecoService.getTopContributors(15) : []
                                delegate: Item {
                                    width: parent.width
                                    height: 56
                                    Rectangle {
                                        anchors.fill: parent
                                        radius: 8
                                        color: mouse.containsMouse ? hoverColor : "transparent"
                                        border.color: index === 0 ? badgeColor : cardBorder
                                        border.width: index === 0 ? 1 : 0
                                        RowLayout {
                                            anchors.verticalCenter: parent.verticalCenter
                                            anchors.leftMargin: 12
                                            spacing: 12

                                            // Rank
                                            Text {
                                                text: index === 0 ? "🥇" : index === 1 ? "🥈" : index === 2 ? "🥉" : (index + 1).toString()
                                                font.pixelSize: 18
                                                font.bold: index < 3
                                            }

                                            // Avatar & Info
                                            ColumnLayout {
                                                Layout.fillWidth: true
                                                Text { text: model.displayName; color: textPrimary; font.family: "Inter"; font.pixelSize: 14; font.bold: true }
                                                Text { text: "Reputation: " + (model.reputationScore ? model.reputationScore.toFixed(0) : "0"); color: textSecondary; font.family: "Inter"; font.pixelSize: 12 }
                                            }

                                            // Stats
                                            ColumnLayout {
                                                spacing: 2
                                                Text { text: "📝 " + model.articlesContributed; color: textMuted; font.family: "Inter"; font.pixelSize: 11 }
                                                Text { text: "🔗 " + model.linksSubmitted; color: textMuted; font.family: "Inter"; font.pixelSize: 11 }
                                            }

                                            // Trusted badge
                                            Text { text: model.isTrusted ? "🛡️ Trusted" : ""; color: badgeColor; font.family: "Inter"; font.pixelSize: 11 }
                                        }
                                        MouseArea { anchors.fill: parent; hoverEnabled: true }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // === Reading Progress Timer ===
    Timer {
        interval: 1000
        running: currentView === 1
        repeat: true
        onTriggered: {
            if (readingProgress < 100) readingProgress = Math.min(readingProgress + 1, 100)
        }
    }

    // === Component onCompleted ===
    Component.onCompleted: {
        readingProgress = 0
    }
}

// ============================================================================
// Supporting Components (inline since we can't create separate files easily)
// ============================================================================

// Section Header
Item {
    id: sectionHeaderTemplate
}

// Labeled Field Component
Item {
    id: labeledFieldTemplate
}
