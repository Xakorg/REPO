import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Window {
    id: storeWindow
    width: 1440
    height: 900
    minimumWidth: 980
    minimumHeight: 680
    visible: true
    visibility: Window.FullScreen
    title: "Voltra Store"
    color: "#090b11"

    property string searchText: ""
    property var filteredApps: {
        var apps = StoreEngine.applications
        var query = searchText.trim().toLowerCase()
        return apps.filter(function(app) {
            return query.length === 0 || app.name.toLowerCase().indexOf(query) >= 0
                    || app.id.toLowerCase().indexOf(query) >= 0
                    || app.description.toLowerCase().indexOf(query) >= 0
        })
    }

    Rectangle {
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0; color: "#101322" }
            GradientStop { position: 0.55; color: "#090b11" }
            GradientStop { position: 1; color: "#0c1019" }
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Rectangle {
            Layout.fillWidth: true
            Layout.preferredHeight: 82
            color: "#bb0c0f17"
            border.color: "#20ffffff"
            RowLayout {
                anchors.fill: parent
                anchors.leftMargin: 38
                anchors.rightMargin: 38
                spacing: 24
                Text {
                    text: "VOLTRA"
                    color: "white"
                    font.pixelSize: 25
                    font.bold: true
                    font.letterSpacing: 2
                }
                Rectangle { width: 1; height: 30; color: "#33ffffff" }
                Text { text: "STORE"; color: "#a9aec1"; font.pixelSize: 13; font.bold: true; font.letterSpacing: 2 }
                Item { Layout.fillWidth: true }
                TextField {
                    Layout.preferredWidth: 310
                    Layout.preferredHeight: 42
                    placeholderText: "Search all Flathub apps"
                    onTextChanged: storeWindow.searchText = text
                    color: "white"
                    leftPadding: 16
                    background: Rectangle { radius: 12; color: "#151925"; border.color: "#303648" }
                }
                Button {
                    text: "×"
                    onClicked: storeWindow.close()
                    contentItem: Text { text: parent.text; color: "#cbd0df"; font.pixelSize: 24; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
                    background: Rectangle { radius: 20; color: "#252a39" }
                    Layout.preferredWidth: 40
                    Layout.preferredHeight: 40
                }
            }
        }

        ScrollView {
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            ScrollBar.vertical.policy: ScrollBar.AsNeeded

            ColumnLayout {
                width: Math.max(storeWindow.width - 76, 904)
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: 28
                Layout.topMargin: 28
                Layout.bottomMargin: 40

                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 270
                    radius: 24
                    clip: true
                    gradient: Gradient {
                        GradientStop { position: 0; color: "#4b2f9b" }
                        GradientStop { position: 0.5; color: "#273b76" }
                        GradientStop { position: 1; color: "#123446" }
                    }
                    Rectangle { width: 400; height: 400; radius: 200; color: "#22b7a4ff"; x: parent.width - 340; y: -150 }
                    ColumnLayout {
                        anchors.left: parent.left
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: 44
                        width: parent.width * 0.62
                        spacing: 12
                        Text { text: "YOUR NEXT FAVORITE APP"; color: "#d3caff"; font.pixelSize: 12; font.bold: true; font.letterSpacing: 2 }
                        Text { text: "A store for the\nway you work and play."; color: "white"; font.pixelSize: 34; font.bold: true; lineHeight: 1.05 }
                        Text { text: "Browse the full Flathub catalog and install apps directly with Flatpak."; color: "#e0e3f1"; font.pixelSize: 14; wrapMode: Text.WordWrap; Layout.fillWidth: true }
                    }
                    Rectangle {
                        anchors.right: parent.right
                        anchors.rightMargin: 70
                        anchors.verticalCenter: parent.verticalCenter
                        width: 170; height: 170; radius: 38; rotation: 9
                        color: "#bbffffff"; border.color: "#77ffffff"
                        Text { anchors.centerIn: parent; text: "✦"; color: "white"; font.pixelSize: 92 }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 18
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 5
                        Text { text: "Discover apps"; color: "white"; font.pixelSize: 25; font.bold: true }
                        Text { text: StoreEngine.flatpakAvailable ? "Every app published on the configured Flathub remote." : "Flatpak is not installed on this system."; color: "#9299ad"; font.pixelSize: 13 }
                    }
                    Button {
                        text: "Refresh"
                        onClicked: StoreEngine.refresh()
                        enabled: !StoreEngine.busy
                        contentItem: Text { text: parent.text; color: "#d8dced"; font.pixelSize: 13; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
                        background: Rectangle { radius: 10; color: "#151925"; border.color: "#303648" }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    Text { text: "All Flathub apps"; color: "white"; font.pixelSize: 18; font.bold: true }
                    Item { Layout.fillWidth: true }
                    Text { text: storeWindow.filteredApps.length + " apps"; color: "#9299ad"; font.pixelSize: 12 }
                }

                Rectangle {
                    visible: StoreEngine.applications.length === 0 && !StoreEngine.busy
                    Layout.fillWidth: true
                    Layout.preferredHeight: visible ? 190 : 0
                    radius: 18
                    color: "#11151f"
                    border.color: "#282e3e"
                    ColumnLayout {
                        anchors.centerIn: parent
                        spacing: 12
                        Text { text: StoreEngine.flatpakAvailable ? "Connect to Flathub" : "Flatpak is unavailable"; color: "white"; font.pixelSize: 18; font.bold: true; Layout.alignment: Qt.AlignHCenter }
                        Text { text: StoreEngine.statusMessage; color: "#a5acc0"; font.pixelSize: 12; Layout.alignment: Qt.AlignHCenter }
                        Button {
                            visible: StoreEngine.flatpakAvailable && !StoreEngine.flathubConfigured
                            text: "Add Flathub"
                            enabled: !StoreEngine.busy
                            onClicked: StoreEngine.addFlathub()
                            contentItem: Text { text: parent.text; color: "white"; font.pixelSize: 12; font.bold: true; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
                            background: Rectangle { radius: 10; color: "#6244d3" }
                            Layout.alignment: Qt.AlignHCenter
                        }
                        Button {
                            visible: StoreEngine.flatpakAvailable && StoreEngine.flathubConfigured
                            text: "Load catalog"
                            enabled: !StoreEngine.busy
                            onClicked: StoreEngine.refresh()
                            contentItem: Text { text: parent.text; color: "white"; font.pixelSize: 12; font.bold: true; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
                            background: Rectangle { radius: 10; color: "#6244d3" }
                            Layout.alignment: Qt.AlignHCenter
                        }
                    }
                }

                GridView {
                    id: appGrid
                    Layout.fillWidth: true
                    Layout.preferredHeight: Math.max(contentHeight, 180)
                    cellWidth: Math.max(280, Math.floor(width / 3))
                    cellHeight: 176
                    interactive: false
                    visible: StoreEngine.applications.length > 0
                    model: storeWindow.filteredApps
                    delegate: Rectangle {
                        required property var modelData
                        width: appGrid.cellWidth - 12
                        height: appGrid.cellHeight - 12
                        radius: 17
                        color: "#11151f"
                        border.color: "#282e3e"
                        RowLayout {
                            anchors.fill: parent
                            anchors.margins: 17
                            spacing: 13
                            Rectangle {
                                Layout.alignment: Qt.AlignTop
                                width: 54; height: 54; radius: 15
                                color: "#22283a"
                                Text { anchors.centerIn: parent; text: modelData.icon; color: "white"; font.pixelSize: 28 }
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.fillHeight: true
                                spacing: 5
                                Text { text: modelData.name; color: "white"; font.pixelSize: 15; font.bold: true; elide: Text.ElideRight; Layout.fillWidth: true }
                                Text { text: "Flathub" + (modelData.version.length ? " · " + modelData.version : ""); color: "#858da2"; font.pixelSize: 10; elide: Text.ElideRight; Layout.fillWidth: true }
                                Text { text: modelData.description; color: "#b6bdcf"; font.pixelSize: 11; wrapMode: Text.WordWrap; maximumLineCount: 2; elide: Text.ElideRight; Layout.fillWidth: true; Layout.fillHeight: true; verticalAlignment: Text.AlignVCenter }
                                RowLayout {
                                    Layout.fillWidth: true
                                    Button {
                                        Layout.fillWidth: true
                                        Layout.preferredWidth: 88
                                        Layout.preferredHeight: 32
                                        text: modelData.installed ? "Installed" : (StoreEngine.busy ? "Working…" : "Install")
                                        enabled: !modelData.installed && !StoreEngine.busy
                                        onClicked: {
                                            StoreEngine.install(modelData.id)
                                        }
                                        contentItem: Text { text: parent.text; color: parent.enabled ? "white" : "#9299aa"; font.pixelSize: 11; font.bold: true; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
                                        background: Rectangle { radius: 8; color: parent.enabled ? "#6244d3" : "#262b38" }
                                    }
                                }
                            }
                        }
                    }
                }

                Rectangle {
                    visible: StoreEngine.statusMessage.length > 0
                    Layout.fillWidth: true
                    Layout.preferredHeight: visible ? 52 : 0
                    radius: 12
                    color: "#20263a"
                    Text { anchors.fill: parent; anchors.leftMargin: 16; anchors.rightMargin: 16; text: StoreEngine.statusMessage; color: "#e0e4f2"; font.pixelSize: 12; wrapMode: Text.WordWrap; verticalAlignment: Text.AlignVCenter }
                }
            }
        }
    }
}
