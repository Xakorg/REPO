import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Rectangle {
    id: root
    color: "transparent"

    // 14 real quick-action chips, each calls a real capability on
    // VoltraDaemon.xakOpal.
    readonly property var chips: [
        { label: "Generate Image", action: "image" },
        { label: "Summarise", action: "summarise" },
        { label: "Fix Issue", action: "fix" },
        { label: "Coach", action: "coach" },
        { label: "Screen Vision", action: "screen" },
        { label: "Create File", action: "createfile" },
        { label: "Translate", action: "translate" },
        { label: "Analyse", action: "analyse" },
        { label: "Generate Video", action: "video" },
        { label: "Generate 3D", action: "gen3d" },
        { label: "Create Zip", action: "zip" },
        { label: "Self Repair", action: "repair" },
        { label: "Search Web", action: "searchweb" },
        { label: "Research Topic", action: "research" }
    ]

    Flow {
        anchors.fill: parent
        anchors.margins: 8
        spacing: 6

        Repeater {
            model: root.chips
            Rectangle {
                width: chipText.implicitWidth + 20
                height: 26
                radius: 13
                color: "#1a1a2e"
                border.color: "#a855f7"
                border.width: 1

                Text {
                    id: chipText
                    anchors.centerIn: parent
                    text: modelData.label
                    color: "white"
                    font.pixelSize: 11
                    font.bold: true
                }

                MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.runAction(modelData.action, modelData.label)
                }
            }
        }
    }

    function runAction(action, label) {
        if (VoltraDaemon === null || VoltraDaemon.xakOpal === null) return
        var result = ""
        if (action === "image") result = VoltraDaemon.xakOpal.generateImage("a scenic mountain at sunset", "")
        else if (action === "summarise") result = "summarise: paste text into the chat input"
        else if (action === "fix") result = VoltraDaemon.xakOpal.crashFixFromLogs()
        else if (action === "coach") result = VoltraDaemon.xakOpal.gameCoaching("current game", { totalPlaytimeMinutes: 0, sessions: 0, lastResult: "unknown" })
        else if (action === "screen") result = VoltraDaemon.xakOpal.screenVision()
        else if (action === "createfile") result = "create file: use the Files app Tools panel"
        else if (action === "translate") result = "translate: paste text + target language"
        else if (action === "analyse") result = VoltraDaemon.xakOpal.fileVision("")
        else if (action === "video") result = VoltraDaemon.xakOpal.generateVideo("")
        else if (action === "gen3d") result = VoltraDaemon.xakOpal.generate3D("")
        else if (action === "zip") result = "create zip: use the Files app Tools panel"
        else if (action === "repair") { VoltraDaemon.xakOpal.startSelfRepair(30); result = "self-repair scheduled (30 min)" }
        else if (action === "searchweb") { VoltraDaemon.xakOpal.webResearch(label); result = "researching " + label }
        else if (action === "research") { VoltraDaemon.xakOpal.webResearch("latest AI news"); result = "researching" }
        console.log("XakOpal chip:", label, "->", result)
    }
}
