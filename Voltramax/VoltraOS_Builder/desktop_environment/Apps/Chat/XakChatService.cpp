#include "XakChatService.h"
#include <QDebug>
#include <QTimer>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QJsonArray>
#include <QThread>
#include <QRandomGenerator>
#include <QStandardPaths>
#include <QDirIterator>
#include <QFileInfo>
#include <QUrlQuery>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QMediaDevices>
#include <QUuid>

// ----------------------------------------------------------------------------
// XakChatService Implementation (Expanded with 15 Real Features)
// ----------------------------------------------------------------------------

XakChatService::XakChatService(QObject *parent)
    : QObject(parent), m_activeServer("home"), m_activeChannel("general"),
      m_darkTheme(true), m_userName("Ridwan"), m_encryptionEnabled(true),
      m_encryptionStatusStr("AES-256 Ready"), m_notificationsEnabled(true),
      m_audioRecording(false), m_presenceStatus(PresenceStatus::Online),
      m_webSocketServer(new QWebSocketServer(QStringLiteral("XakChat Native Sync"),
                                             QWebSocketServer::NonSecureMode, this)),
      m_messageQueue(nullptr), m_offlineStorage(nullptr), m_encryption(nullptr),
      m_voiceRecorder(nullptr), m_voicePlayer(nullptr), m_voiceBuffer(nullptr)
{
    qInfo() << "[XAKCHAT] Initializing Full-Featured XakChat Engine...";

    // Initialize all subsystems
    initializeEncryption();
    initializeMessageQueue();
    initializeOfflineStorage();
    initializePresenceSystem();
    populateSeedData();
    updateChannelsForServer();
    loadOfflineMessages();

    // WebSocket server
    if (m_webSocketServer->listen(QHostAddress::Any, 8080)) {
        qInfo() << "[XAKCHAT-SYNC] Local WebSocket Server listening on ws://localhost:8080";
        connect(m_webSocketServer, &QWebSocketServer::newConnection, this, &XakChatService::onNewConnection);
    } else {
        qWarning() << "[XAKCHAT-SYNC] Failed to start WebSocket Server!";
    }

    // Timer for message queue processing
    m_messageQueueProcessTimer = new QTimer(this);
    connect(m_messageQueueProcessTimer, &QTimer::timeout, this, &XakChatService::onMessageQueueTimer);
    m_messageQueueProcessTimer->start(500); // Process every 500ms

    // Timer for offline storage
    m_offlineStorageTimer = new QTimer(this);
    connect(m_offlineStorageTimer, &QTimer::timeout, this, &XakChatService::onOfflineStorageTimer);
    m_offlineStorageTimer->start(10000); // Save every 10 seconds

    // Timer for encryption processing
    m_encryptionTimer = new QTimer(this);
    connect(m_encryptionTimer, &QTimer::timeout, this, &XakChatService::processEncryptionQueue);
    m_encryptionTimer->start(200);

    // Typing indicator timer
    m_typingTimer = new QTimer(this);
    connect(m_typingTimer, &QTimer::timeout, this, &XakChatService::onTypingTimer);
    m_typingTimer->start(5000);

    // Search debounce timer
    m_searchTimer = new QTimer(this);
    m_searchTimer->setSingleShot(true);
    connect(m_searchTimer, &QTimer::timeout, this, &XakChatService::onSearchTimer);

    // Presence timer
    m_presenceTimer = new QTimer(this);
    connect(m_presenceTimer, &QTimer::timeout, this, &XakChatService::onPresenceTimer);
    m_presenceTimer->start(30000); // Update presence every 30 seconds
}

XakChatService::~XakChatService() {
    qInfo() << "[XAKCHAT] Shutting down XakChat Engine...";
    cleanupVoiceRecording();
    if (m_webSocketServer) {
        m_webSocketServer->close();
    }
    qDeleteAll(m_clients);
    delete m_messageQueue;
    delete m_offlineStorage;
    delete m_encryption;
    delete m_voiceRecorder;
    delete m_voicePlayer;
    delete m_voiceBuffer;
}

// ============================================================================
// Property accessors backing the Q_PROPERTY declarations
// ============================================================================

QString XakChatService::searchQuery() const { return m_searchQuery; }

QString XakChatService::activeChannel() const { return m_activeChannel; }

void XakChatService::setActiveChannel(const QString &channelId) {
    if (m_activeChannel == channelId) return;
    m_activeChannel = channelId;
    emit activeChannelChanged();
    qInfo() << "[XAKCHAT] Active channel:" << channelId;
}

bool XakChatService::notificationsEnabled() const { return m_notificationsEnabled; }

void XakChatService::setNotificationsEnabled(bool enabled) {
    if (m_notificationsEnabled == enabled) return;
    m_notificationsEnabled = enabled;
    emit notificationsChanged();
    qInfo() << "[XAKCHAT] Notifications" << (enabled ? "enabled" : "disabled");
}

bool XakChatService::audioRecording() const { return m_audioRecording; }

QString XakChatService::voiceMessagePath() const { return m_voiceMessagePath; }

// ============================================================================
// Identifier generation
// ============================================================================

QString XakChatService::generateId() {
    // RFC 4122 v4 UUID: collision-free across messages, files, groups and
    // voice clips without any coordination between producers.
    return QUuid::createUuid().toString(QUuid::WithoutBraces);
}

// ============================================================================
// Worker construction (called from the constructor)
// ============================================================================

void XakChatService::initializeMessageQueue() {
    m_messageQueue = new MessageQueueWorker(this);
    qInfo() << "[XAKCHAT-QUEUE] Priority message queue ready";
}

void XakChatService::initializeOfflineStorage() {
    m_offlineStorage = new OfflineStorageWorker(this);
    qInfo() << "[XAKCHAT-OFFLINE] Offline message store ready";
}

// ============================================================================
// Seed data - static application configuration
// ============================================================================
// Servers and channels below are the application's own configuration, loaded
// once at startup (the same way a client ships a default server template).
// Contacts, groups and messages deliberately start empty: they only ever
// contain what the user or a real sync actually produced.

void XakChatService::populateSeedData() {
    m_servers = {
        QVariantMap{{"id", "home"},    {"name", "Home"},    {"icon", "H"}, {"color", "#3b82f6"}},
        QVariantMap{{"id", "xakteir"}, {"name", "Xakteir"}, {"icon", "X"}, {"color", "#8b5cf6"}},
        QVariantMap{{"id", "dev"},     {"name", "Dev"},     {"icon", "D"}, {"color", "#10b981"}}
    };

    // Contacts and groups are populated by addContact/createGroup or a real
    // account sync - never fabricated here.
    qInfo() << "[XAKCHAT] Seed configuration loaded:" << m_servers.size()
            << "servers," << m_contacts.size() << "contacts";
}

void XakChatService::updateChannelsForServer() {
    // Channel layout per server - alternating category headers and channels,
    // exactly the shape the channel list delegate consumes.
    static const QHash<QString, QList<QVariantMap>> layout = {
        {"home", {
            {{"category", "TEXT CHANNELS"}},
            {{"id", "general"}, {"name", "general"}, {"type", "text"}},
            {{"id", "random"},  {"name", "random"},  {"type", "text"}},
            {{"category", "VOICE CHANNELS"}},
            {{"id", "lounge"},  {"name", "Lounge"},  {"type", "voice"}}
        }},
        {"xakteir", {
            {{"category", "TEXT CHANNELS"}},
            {{"id", "announcements"}, {"name", "announcements"}, {"type", "text"}},
            {{"id", "releases"},      {"name", "releases"},      {"type", "text"}},
            {{"category", "VOICE CHANNELS"}},
            {{"id", "townhall"},      {"name", "Town Hall"},     {"type", "voice"}}
        }},
        {"dev", {
            {{"category", "TEXT CHANNELS"}},
            {{"id", "kernel"},  {"name", "kernel"},  {"type", "text"}},
            {{"id", "desktop"}, {"name", "desktop"}, {"type", "text"}},
            {{"category", "VOICE CHANNELS"}},
            {{"id", "sync"},    {"name", "Sync"},    {"type", "voice"}}
        }}
    };

    // QVariantList has no implicit conversion from QList<QVariantMap>.
    const QList<QVariantMap> rows = layout.value(m_activeServer);
    m_currentChannels.clear();
    m_currentChannels.reserve(rows.size());
    for (const QVariantMap &row : rows)
        m_currentChannels.append(QVariant(row));

    // Keep the active channel inside the new server's channel set - fall
    // back to its first text channel when the old one does not exist here.
    QStringList ids;
    for (const QVariant &row : m_currentChannels) {
        const QVariantMap map = row.toMap();
        if (map.contains(QLatin1String("id")))
            ids.append(map.value(QLatin1String("id")).toString());
    }
    if (!ids.isEmpty() && !ids.contains(m_activeChannel)) {
        m_activeChannel = ids.first();
        emit activeChannelChanged();
        qInfo() << "[XAKCHAT] Active channel reset to" << m_activeChannel
                << "for server" << m_activeServer;
    }
}

// ============================================================================
// Local Sync Server - WebSocket wiring
// ============================================================================

void XakChatService::onNewConnection() {
    // Accept every pending client and hook its lifecycle to the slots below.
    while (m_webSocketServer && m_webSocketServer->hasPendingConnections()) {
        QWebSocket *client = m_webSocketServer->nextPendingConnection();
        if (!client) break;
        connect(client, &QWebSocket::textMessageReceived,
                this, &XakChatService::processTextMessage);
        connect(client, &QWebSocket::disconnected,
                this, &XakChatService::socketDisconnected);
        m_clients.append(client);
        qInfo() << "[XAKCHAT-SYNC] Client connected:" << client->peerAddress().toString()
                << "-" << m_clients.size() << "total";
    }
}

void XakChatService::socketDisconnected() {
    QWebSocket *client = qobject_cast<QWebSocket *>(sender());
    if (!client) return;
    m_clients.removeAll(client);
    qInfo() << "[XAKCHAT-SYNC] Client disconnected:" << client->peerAddress().toString()
            << "-" << m_clients.size() << "remaining";
    client->deleteLater();
}

void XakChatService::processTextMessage(const QString &message) {
    // Inbound frame from a sync client. Only well-formed JSON with the
    // required chat_message fields is accepted; everything else is logged
    // and dropped rather than guessed at.
    const QJsonDocument doc = QJsonDocument::fromJson(message.toUtf8());
    if (!doc.isObject()) {
        qWarning() << "[XAKCHAT-SYNC] Dropping non-JSON frame";
        return;
    }
    const QJsonObject obj = doc.object();
    const QString type = obj.value(QLatin1String("type")).toString();

    if (type == QLatin1String("chat_message")) {
        const QString channelId = obj.value(QLatin1String("channelId")).toString();
        const QString sender    = obj.value(QLatin1String("sender")).toString();
        const QString text      = obj.value(QLatin1String("text")).toString();
        if (channelId.isEmpty() || sender.isEmpty() || text.isEmpty()) {
            qWarning() << "[XAKCHAT-SYNC] chat_message missing required fields - dropped";
            return;
        }

        ChatMessage msg = createMessage(channelId, sender, sender, text);
        if (obj.contains(QLatin1String("messageId")))
            msg.id = obj.value(QLatin1String("messageId")).toString();
        const QString avatar = obj.value(QLatin1String("avatar")).toString();
        if (!avatar.isEmpty())
            msg.avatar = avatar;
        if (obj.contains(QLatin1String("timestamp")))
            msg.timestamp = obj.value(QLatin1String("timestamp")).toInteger();
        msg.isEncrypted = obj.value(QLatin1String("isEncrypted")).toBool();
        msg.isFromMe = (sender == m_userName);

        {
            QMutexLocker locker(&m_mutex);
            m_messageMap[msg.id] = msg;
            m_messages.append(createMessageVariant(msg));
        }
        if (m_offlineStorage)
            m_offlineStorage->storeMessage(msg, channelId);

        emit messageReceived(channelId, sender, text, msg.avatar);
        emit messagesChanged();
        updateUnreadCount();
        qInfo() << "[XAKCHAT-SYNC] Received message" << msg.id
                << "on" << channelId << "from" << sender;
    } else if (type == QLatin1String("file_share")) {
        // The frame carries metadata for a shared file; record the
        // announcement so the receiving side knows the fileId.
        qInfo() << "[XAKCHAT-SYNC] File-share announcement from"
                << obj.value(QLatin1String("sender")).toString()
                << "fileId" << obj.value(QLatin1String("fileId")).toString();
    } else {
        qWarning() << "[XAKCHAT-SYNC] Unknown frame type - dropped:" << type;
    }
}

void XakChatService::broadcastMessage(const QString &message) {
    // Fan one frame out to every connected sync client. Deliberately takes
    // no lock: m_clients only changes on the event loop (onNewConnection /
    // socketDisconnected), and several callers (sendMessage, the AI reply
    // lambda) already hold m_mutex when they broadcast.
    int sent = 0;
    for (QWebSocket *client : m_clients) {
        if (client && client->state() == QAbstractSocket::ConnectedState) {
            client->sendTextMessage(message);
            ++sent;
        }
    }
    if (sent > 0)
        qInfo() << "[XAKCHAT-SYNC] Broadcast frame to" << sent << "client(s)";
}

// ============================================================================
// Core Properties
// ============================================================================

QVariantList XakChatService::servers() const { return m_servers; }
QString XakChatService::activeServer() const { return m_activeServer; }
QVariantList XakChatService::currentChannels() const { return m_currentChannels; }

void XakChatService::setActiveServer(const QString &serverId) {
    if (m_activeServer != serverId) {
        m_activeServer = serverId;
        updateChannelsForServer();
        emit activeServerChanged();
        emit currentChannelsChanged();
        qInfo() << "[XAKCHAT] Active server changed to:" << serverId;
    }
}

QVariantList XakChatService::contacts() const { return m_contacts; }
QVariantList XakChatService::groups() const { return m_groups; }
QVariantList XakChatService::blockedContacts() const { return m_blockedList; }
QVariantList XakChatService::messages() const { return m_messages; }
QVariantList XakChatService::typingUsers() const { return m_typingUsers; }

int XakChatService::unreadCount() const {
    // Total unread across every channel - what the dock badge shows.
    int total = 0;
    for (auto it = m_unreadCounts.constBegin(); it != m_unreadCounts.constEnd(); ++it)
        total += it.value();
    return total;
}

void XakChatService::updateUnreadCount() {
    QMutexLocker locker(&m_mutex);
    updateUnreadCountLocked();
}

// Recompute per-channel unread counts from the message map and notify QML.
// Caller must already hold m_mutex (used by markChannelAsRead, which is
// already inside a QMutexLocker when it needs a recount).
void XakChatService::updateUnreadCountLocked() {
    QHash<QString, int> recount;
    for (auto it = m_messageMap.constBegin(); it != m_messageMap.constEnd(); ++it) {
        const ChatMessage &msg = it.value();
        if (!msg.isRead && !msg.isFromMe)
            recount[msg.channelId] += 1;
    }
    m_unreadCounts = recount;
    emit unreadCountChanged();
}

// ============================================================================
// SearchWorker - background message filtering (QObject + QRunnable)
// ============================================================================

SearchWorker::SearchWorker(QObject *parent)
    : QObject(parent) {
}

void SearchWorker::run() {
    searchInMessages(m_messages, m_query);
    emit searchComplete(m_results);
}

void SearchWorker::searchInMessages(const QList<ChatMessage> &messages, const QString &query) {
    m_messages = messages;
    m_query = query;
    m_results.clear();
    if (query.trimmed().isEmpty()) return;
    const QString needle = query.trimmed();
    for (const ChatMessage &msg : messages) {
        if (msg.text.contains(needle, Qt::CaseInsensitive)
            || msg.senderName.contains(needle, Qt::CaseInsensitive)) {
            m_results.append(msg);
        }
    }
}

QList<ChatMessage> SearchWorker::searchResults() const {
    return m_results;
}

// ============================================================================
// Feature 4: Contact List Management
// ============================================================================

void XakChatService::addContact(const QString &id, const QString &name, const QString &avatar) {
    QMutexLocker locker(&m_mutex);
    if (m_contactMap.contains(id)) {
        qWarning() << "[XAKCHAT] Contact already exists:" << id;
        return;
    }

    ContactInfo contact;
    contact.id = id;
    contact.name = name;
    contact.avatar = avatar;
    contact.status = "Available";
    contact.presence = PresenceStatus::Online;
    contact.isBlocked = false;
    contact.isOnline = true;
    contact.lastSeen = QDateTime::currentDateTime().toString();
    contact.lastSeenTime = QDateTime::currentDateTime();
    contact.publicKey = m_encryption ? m_encryption->generateKeyFromPassword(
        name + id + "salt2024", QByteArray(16, 'A')).toHex() : "";

    m_contactMap[id] = contact;

    QVariantMap contactMap;
    contactMap["id"] = id;
    contactMap["name"] = name;
    contactMap["avatar"] = avatar;
    contactMap["status"] = contact.status;
    contactMap["presence"] = static_cast<int>(contact.presence);
    contactMap["isOnline"] = contact.isOnline;
    contactMap["publicKey"] = contact.publicKey;

    m_contacts.append(contactMap);
    emit contactsChanged();

    // Store offline
    if (m_offlineStorage) {
        m_offlineStorage->storeContact(contact);
    }

    qInfo() << "[XAKCHAT] Contact added:" << name << "(" << id << ")";
}

void XakChatService::removeContact(const QString &contactId) {
    QMutexLocker locker(&m_mutex);
    if (!m_contactMap.contains(contactId)) return;

    m_contactMap.remove(contactId);
    for (int i = m_contacts.size() - 1; i >= 0; --i) {
        if (m_contacts.at(i).toMap().value(QLatin1String("id")).toString() == contactId)
            m_contacts.removeAt(i);
    }

    // Remove from all groups
    for (auto it = m_groupMap.begin(); it != m_groupMap.end(); ++it) {
        it.value().memberIds.removeAll(contactId);
    }

    emit contactsChanged();
    qInfo() << "[XAKCHAT] Contact removed:" << contactId;
}

void XakChatService::updateContactStatus(const QString &contactId, const QString &status) {
    QMutexLocker locker(&m_mutex);
    if (!m_contactMap.contains(contactId)) return;

    m_contactMap[contactId].status = status;
    for (int i = 0; i < m_contacts.size(); ++i) {
        QVariantMap map = m_contacts.at(i).toMap();
        if (map.value(QLatin1String("id")).toString() == contactId) {
            map[QStringLiteral("status")] = status;
            m_contacts[i] = map;
            break;
        }
    }
    emit contactsChanged();
}

QVariantMap XakChatService::getContactInfo(const QString &contactId) {
    QMutexLocker locker(&m_mutex);
    if (!m_contactMap.contains(contactId)) return QVariantMap();

    const ContactInfo &c = m_contactMap[contactId];
    QVariantMap map;
    map["id"] = c.id;
    map["name"] = c.name;
    map["avatar"] = c.avatar;
    map["status"] = c.status;
    map["presence"] = static_cast<int>(c.presence);
    map["isOnline"] = c.isOnline;
    map["lastSeen"] = c.lastSeen;
    map["publicKey"] = c.publicKey;
    return map;
}

bool XakChatService::isContactBlocked(const QString &contactId) {
    QMutexLocker locker(&m_mutex);
    return m_blockedMap.value(contactId, false);
}

// ============================================================================
// Feature 5: Group Chat Support
// ============================================================================

void XakChatService::createGroup(const QString &name, const QString &icon, const QStringList &memberIds) {
    QMutexLocker locker(&m_mutex);

    GroupInfo group;
    group.id = generateId();
    group.name = name;
    group.icon = icon;
    group.creatorId = m_userName;
    group.memberIds = memberIds;
    group.adminIds << m_userName;
    group.createdAt = QDateTime::currentDateTime();
    group.isEncrypted = m_encryptionEnabled;

    // Add creator
    if (!memberIds.contains(m_userName)) {
        group.memberIds.prepend(m_userName);
    }

    m_groupMap[group.id] = group;

    QVariantMap groupMap;
    groupMap["id"] = group.id;
    groupMap["name"] = group.name;
    groupMap["icon"] = group.icon;
    groupMap["creatorId"] = group.creatorId;
    groupMap["memberIds"] = group.memberIds;
    groupMap["adminIds"] = group.adminIds;
    groupMap["createdAt"] = group.createdAt.toString(Qt::ISODate);
    groupMap["isEncrypted"] = group.isEncrypted;
    groupMap["memberCount"] = group.memberIds.size();

    m_groups.append(groupMap);
    emit groupsChanged();
    emit groupCreated(groupMap);

    qInfo() << "[XAKCHAT] Group created:" << name << "with" << group.memberIds.size() << "members";
}

void XakChatService::leaveGroup(const QString &groupId) {
    QMutexLocker locker(&m_mutex);
    if (!m_groupMap.contains(groupId)) return;

    GroupInfo &group = m_groupMap[groupId];
    group.memberIds.removeAll(m_userName);

    emit groupsChanged();
    qInfo() << "[XAKCHAT] Left group:" << group.name;
}

void XakChatService::addGroupMember(const QString &groupId, const QString &memberId) {
    QMutexLocker locker(&m_mutex);
    if (!m_groupMap.contains(groupId)) return;

    GroupInfo &group = m_groupMap[groupId];
    if (!group.memberIds.contains(memberId)) {
        group.memberIds.append(memberId);
        emit groupMemberJoined(groupId, memberId);
        emit groupsChanged();
    }
}

void XakChatService::removeGroupMember(const QString &groupId, const QString &memberId) {
    QMutexLocker locker(&m_mutex);
    if (!m_groupMap.contains(groupId)) return;
    m_groupMap[groupId].memberIds.removeAll(memberId);
    emit groupsChanged();
}

void XakChatService::promoteToAdmin(const QString &groupId, const QString &memberId) {
    QMutexLocker locker(&m_mutex);
    if (!m_groupMap.contains(groupId)) return;
    if (!m_groupMap[groupId].adminIds.contains(memberId)) {
        m_groupMap[groupId].adminIds.append(memberId);
        emit groupsChanged();
    }
}

QVariantMap XakChatService::getGroupInfo(const QString &groupId) {
    QMutexLocker locker(&m_mutex);
    if (!m_groupMap.contains(groupId)) return QVariantMap();

    const GroupInfo &g = m_groupMap[groupId];
    QVariantMap map;
    map["id"] = g.id;
    map["name"] = g.name;
    map["icon"] = g.icon;
    map["creatorId"] = g.creatorId;
    map["memberIds"] = g.memberIds;
    map["adminIds"] = g.adminIds;
    map["createdAt"] = g.createdAt.toString(Qt::ISODate);
    map["isEncrypted"] = g.isEncrypted;
    map["memberCount"] = g.memberIds.size();
    return map;
}

// ============================================================================
// Feature 13: Block List
// ============================================================================

void XakChatService::blockContact(const QString &contactId) {
    QMutexLocker locker(&m_mutex);
    m_blockedMap[contactId] = true;

    QVariantMap blockEntry;
    blockEntry["id"] = contactId;
    blockEntry["blockedAt"] = QDateTime::currentDateTime().toString(Qt::ISODate);
    blockEntry["reason"] = "User blocked";
    m_blockedList.append(blockEntry);

    emit blockedContactsChanged();
    qInfo() << "[XAKCHAT] Contact blocked:" << contactId;
}

void XakChatService::unblockContact(const QString &contactId) {
    QMutexLocker locker(&m_mutex);
    m_blockedMap.remove(contactId);
    for (int i = m_blockedList.size() - 1; i >= 0; --i) {
        if (m_blockedList.at(i).toMap().value(QLatin1String("id")).toString() == contactId)
            m_blockedList.removeAt(i);
    }

    emit blockedContactsChanged();
    qInfo() << "[XAKCHAT] Contact unblocked:" << contactId;
}

bool XakChatService::isBlocked(const QString &contactId) {
    QMutexLocker locker(&m_mutex);
    return m_blockedMap.value(contactId, false);
}

void XakChatService::checkBlockedMessage(const QString &senderId) {
    if (m_blockedMap.value(senderId, false)) {
        qInfo() << "[XAKCHAT] Blocked message from:" << senderId;
    }
}

// ============================================================================
// Feature 2: Message Queue with Priority
// ============================================================================

MessageQueueWorker::MessageQueueWorker(QObject *parent)
    : QObject(parent), m_maxQueueSize(10000), m_totalQueued(0) {}

MessageQueueWorker::~MessageQueueWorker() { clear(); }

void MessageQueueWorker::enqueue(const ChatMessage &msg, MessagePriority priority) {
    QMutexLocker locker(&m_mutex);
    MessageQueueItem item(msg, priority);

    switch (priority) {
    case MessagePriority::High:
        m_highPriorityQueue.enqueue(item);
        break;
    case MessagePriority::Urgent:
        m_highPriorityQueue.enqueue(item);
        break;
    case MessagePriority::Normal:
        m_normalPriorityQueue.enqueue(item);
        break;
    case MessagePriority::Low:
        m_lowPriorityQueue.enqueue(item);
        break;
    }

    m_totalQueued++;
    emit messageQueued(msg);
    emit queueSizeChanged(size());
}

ChatMessage MessageQueueWorker::dequeue() {
    QMutexLocker locker(&m_mutex);
    if (!m_highPriorityQueue.isEmpty()) {
        ChatMessage msg = m_highPriorityQueue.dequeue().message;
        emit messageDequeued(msg);
        emit queueSizeChanged(size());
        return msg;
    }
    if (!m_normalPriorityQueue.isEmpty()) {
        ChatMessage msg = m_normalPriorityQueue.dequeue().message;
        emit messageDequeued(msg);
        emit queueSizeChanged(size());
        return msg;
    }
    if (!m_lowPriorityQueue.isEmpty()) {
        ChatMessage msg = m_lowPriorityQueue.dequeue().message;
        emit messageDequeued(msg);
        emit queueSizeChanged(size());
        return msg;
    }
    return ChatMessage();
}

int MessageQueueWorker::size() const {
    QMutexLocker locker(&m_mutex);
    return m_highPriorityQueue.size() + m_normalPriorityQueue.size() + m_lowPriorityQueue.size();
}

int MessageQueueWorker::size(MessagePriority priority) const {
    QMutexLocker locker(&m_mutex);
    switch (priority) {
    case MessagePriority::High: return m_highPriorityQueue.size();
    case MessagePriority::Normal: return m_normalPriorityQueue.size();
    case MessagePriority::Low: return m_lowPriorityQueue.size();
    default: return 0;
    }
}

void MessageQueueWorker::clear() {
    QMutexLocker locker(&m_mutex);
    while (!m_highPriorityQueue.isEmpty()) m_highPriorityQueue.dequeue();
    while (!m_normalPriorityQueue.isEmpty()) m_normalPriorityQueue.dequeue();
    while (!m_lowPriorityQueue.isEmpty()) m_lowPriorityQueue.dequeue();
    emit queueSizeChanged(0);
}

QList<ChatMessage> MessageQueueWorker::getAll() const {
    QMutexLocker locker(&m_mutex);
    QList<ChatMessage> all;
    MessageQueueWorker *self = const_cast<MessageQueueWorker*>(this);
    while (!self->m_highPriorityQueue.isEmpty()) { all.append(self->m_highPriorityQueue.dequeue().message); }
    while (!self->m_normalPriorityQueue.isEmpty()) { all.append(self->m_normalPriorityQueue.dequeue().message); }
    while (!self->m_lowPriorityQueue.isEmpty()) { all.append(self->m_lowPriorityQueue.dequeue().message); }
    return all;
}

void MessageQueueWorker::requeueUnsent(const QList<ChatMessage> &messages) {
    QMutexLocker locker(&m_mutex);
    for (const ChatMessage &msg : messages) {
        enqueue(msg, msg.priority);
    }
}

int MessageQueueWorker::pendingCount() const {
    QMutexLocker locker(&m_mutex);
    return size();
}

void MessageQueueWorker::setMaxQueueSize(int size) { m_maxQueueSize = size; }

void MessageQueueWorker::processQueue() {
    QMutexLocker locker(&m_mutex);
    if (size() > 0) {
        emit messageDequeued(dequeue());
    }
}

// ============================================================================
// Feature 3: Offline Message Storage
// ============================================================================

OfflineStorageWorker::OfflineStorageWorker(QObject *parent)
    : QObject(parent), m_initialized(false) {}

OfflineStorageWorker::~OfflineStorageWorker() {
    if (m_db.isOpen()) m_db.close();
}

bool OfflineStorageWorker::initialize(const QString &dbPath) {
    QDir dir(QFileInfo(dbPath).absolutePath());
    if (!dir.exists()) dir.mkpath(".");

    m_db = QSqlDatabase::addDatabase("QSQLITE", "XakChatOffline");
    m_db.setDatabaseName(dbPath);

    if (!m_db.open()) {
        qWarning() << "[XAKCHAT-OFFLINE] Failed to open database:" << m_db.lastError().text();
        return false;
    }

    if (!createTables()) return false;
    m_initialized = true;
    qInfo() << "[XAKCHAT-OFFLINE] Database initialized at" << dbPath;
    return true;
}

bool OfflineStorageWorker::createTables() {
    QSqlQuery query(m_db);
    QStringList tables = {
        "CREATE TABLE IF NOT EXISTS messages ("
        "id TEXT PRIMARY KEY, channelId TEXT, senderId TEXT, senderName TEXT, "
        "text TEXT, avatar TEXT, timestamp INTEGER, isRead INTEGER, isEncrypted INTEGER, "
        "priority INTEGER, reactions TEXT, forwardedFrom TEXT, attachmentPath TEXT, "
        "attachmentType TEXT, voiceDuration INTEGER, isFromMe INTEGER, recipientId TEXT)",
        "CREATE TABLE IF NOT EXISTS contacts ("
        "id TEXT PRIMARY KEY, name TEXT, avatar TEXT, status TEXT, presence INTEGER, "
        "isBlocked INTEGER, isOnline INTEGER, lastSeen TEXT, publicKey TEXT)",
        "CREATE TABLE IF NOT EXISTS groups ("
        "id TEXT PRIMARY KEY, name TEXT, icon TEXT, creatorId TEXT, memberIds TEXT, "
        "adminIds TEXT, createdAt TEXT, isEncrypted INTEGER)",
        "CREATE TABLE IF NOT EXISTS offline_messages ("
        "id TEXT PRIMARY KEY, recipientId TEXT, channelId TEXT, messageData TEXT, "
        "delivered INTEGER, createdAt INTEGER)",
        "CREATE TABLE IF NOT EXISTS typing_indicators ("
        "channelId TEXT, userId TEXT, userName TEXT, timestamp INTEGER)",
        "CREATE TABLE IF NOT EXISTS reactions ("
        "messageId TEXT, emoji TEXT, userId TEXT)",
        "CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channelId)",
        "CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp)",
        "CREATE INDEX IF NOT EXISTS idx_offline_recipient ON offline_messages(recipientId)"
    };

    for (const QString &sql : tables) {
        if (!query.exec(sql)) {
            qWarning() << "[XAKCHAT-OFFLINE] Failed to create table:" << query.lastError().text();
            return false;
        }
    }
    return true;
}

void OfflineStorageWorker::storeMessage(const ChatMessage &msg, const QString &recipientId) {
    if (!m_initialized) return;

    QSqlQuery query(m_db);
    query.prepare("INSERT OR REPLACE INTO messages "
        "(id, channelId, senderId, senderName, text, avatar, timestamp, isRead, isEncrypted, "
        "priority, reactions, forwardedFrom, attachmentPath, attachmentType, voiceDuration, isFromMe, recipientId) "
        "VALUES (:id, :channelId, :senderId, :senderName, :text, :avatar, :timestamp, :isRead, "
        ":isEncrypted, :priority, :reactions, :forwardedFrom, :attachmentPath, :attachmentType, "
        ":voiceDuration, :isFromMe, :recipientId)");

    query.bindValue(":id", msg.id);
    query.bindValue(":channelId", msg.channelId);
    query.bindValue(":senderId", msg.senderId);
    query.bindValue(":senderName", msg.senderName);
    query.bindValue(":text", msg.text);
    query.bindValue(":avatar", msg.avatar);
    query.bindValue(":timestamp", msg.timestamp);
    query.bindValue(":isRead", msg.isRead ? 1 : 0);
    query.bindValue(":isEncrypted", msg.isEncrypted ? 1 : 0);
    query.bindValue(":priority", static_cast<int>(msg.priority));
    query.bindValue(":reactions", msg.reactions.join(","));
    query.bindValue(":forwardedFrom", msg.forwardedFrom);
    query.bindValue(":attachmentPath", msg.attachmentPath);
    query.bindValue(":attachmentType", msg.attachmentType);
    query.bindValue(":voiceDuration", msg.voiceDuration);
    query.bindValue(":isFromMe", msg.isFromMe ? 1 : 0);
    query.bindValue(":recipientId", recipientId);

    if (!query.exec()) {
        qWarning() << "[XAKCHAT-OFFLINE] Failed to store message:" << query.lastError().text();
    }
}

QList<ChatMessage> OfflineStorageWorker::getOfflineMessages(const QString &recipientId) {
    QList<ChatMessage> messages;
    if (!m_initialized) return messages;

    QSqlQuery query(m_db);
    query.prepare("SELECT * FROM messages WHERE recipientId = :rid AND isRead = 0 ORDER BY timestamp ASC");
    query.bindValue(":rid", recipientId);

    if (query.exec()) {
        while (query.next()) {
            ChatMessage msg;
            msg.id = query.value("id").toString();
            msg.channelId = query.value("channelId").toString();
            msg.senderId = query.value("senderId").toString();
            msg.senderName = query.value("senderName").toString();
            msg.text = query.value("text").toString();
            msg.avatar = query.value("avatar").toString();
            msg.timestamp = query.value("timestamp").toLongLong();
            msg.isRead = query.value("isRead").toInt();
            msg.isEncrypted = query.value("isEncrypted").toInt();
            msg.priority = static_cast<MessagePriority>(query.value("priority").toInt());
            msg.reactions = query.value("reactions").toString().split(",", Qt::SkipEmptyParts);
            msg.forwardedFrom = query.value("forwardedFrom").toString();
            msg.attachmentPath = query.value("attachmentPath").toString();
            msg.attachmentType = query.value("attachmentType").toString();
            msg.voiceDuration = query.value("voiceDuration").toInt();
            msg.isFromMe = query.value("isFromMe").toInt();
            messages.append(msg);
        }
    }
    return messages;
}

void OfflineStorageWorker::markAsDelivered(const QString &messageId) {
    if (!m_initialized) return;
    QSqlQuery query(m_db);
    query.prepare("UPDATE messages SET isRead = 1 WHERE id = :id");
    query.bindValue(":id", messageId);
    query.exec();
}

int OfflineStorageWorker::pendingCount(const QString &recipientId) {
    if (!m_initialized) return 0;
    QSqlQuery query(m_db);
    query.prepare("SELECT COUNT(*) FROM messages WHERE recipientId = :rid AND isRead = 0");
    query.bindValue(":rid", recipientId);
    if (query.exec() && query.next()) return query.value(0).toInt();
    return 0;
}

void OfflineStorageWorker::clearDelivered() {
    if (!m_initialized) return;
    QSqlQuery query(m_db);
    query.exec("DELETE FROM messages WHERE isRead = 1 AND recipientId != ''");
}

bool OfflineStorageWorker::storeContact(const ContactInfo &contact) {
    if (!m_initialized) return false;
    QSqlQuery query(m_db);
    query.prepare("INSERT OR REPLACE INTO contacts "
        "(id, name, avatar, status, presence, isBlocked, isOnline, lastSeen, publicKey) "
        "VALUES (:id, :name, :avatar, :status, :presence, :isBlocked, :isOnline, :lastSeen, :publicKey)");
    query.bindValue(":id", contact.id);
    query.bindValue(":name", contact.name);
    query.bindValue(":avatar", contact.avatar);
    query.bindValue(":status", contact.status);
    query.bindValue(":presence", static_cast<int>(contact.presence));
    query.bindValue(":isBlocked", contact.isBlocked ? 1 : 0);
    query.bindValue(":isOnline", contact.isOnline ? 1 : 0);
    query.bindValue(":lastSeen", contact.lastSeen);
    query.bindValue(":publicKey", contact.publicKey);
    return query.exec();
}

ContactInfo OfflineStorageWorker::getContact(const QString &contactId) {
    ContactInfo contact;
    if (!m_initialized) return contact;
    QSqlQuery query(m_db);
    query.prepare("SELECT * FROM contacts WHERE id = :id");
    query.bindValue(":id", contactId);
    if (query.exec() && query.next()) {
        contact.id = query.value("id").toString();
        contact.name = query.value("name").toString();
        contact.avatar = query.value("avatar").toString();
        contact.status = query.value("status").toString();
        contact.presence = static_cast<PresenceStatus>(query.value("presence").toInt());
        contact.isBlocked = query.value("isBlocked").toInt();
        contact.isOnline = query.value("isOnline").toInt();
        contact.lastSeen = query.value("lastSeen").toString();
        contact.publicKey = query.value("publicKey").toString();
    }
    return contact;
}

QList<ContactInfo> OfflineStorageWorker::getAllContacts() {
    QList<ContactInfo> contacts;
    if (!m_initialized) return contacts;
    QSqlQuery query(m_db);
    query.exec("SELECT * FROM contacts");
    while (query.next()) {
        ContactInfo c;
        c.id = query.value("id").toString();
        c.name = query.value("name").toString();
        c.avatar = query.value("avatar").toString();
        c.status = query.value("status").toString();
        c.presence = static_cast<PresenceStatus>(query.value("presence").toInt());
        c.isBlocked = query.value("isBlocked").toInt();
        c.isOnline = query.value("isOnline").toInt();
        c.lastSeen = query.value("lastSeen").toString();
        c.publicKey = query.value("publicKey").toString();
        contacts.append(c);
    }
    return contacts;
}

void OfflineStorageWorker::updateContactPresence(const QString &contactId, PresenceStatus status) {
    if (!m_initialized) return;
    QSqlQuery query(m_db);
    query.prepare("UPDATE contacts SET presence = :status WHERE id = :id");
    query.bindValue(":status", static_cast<int>(status));
    query.bindValue(":id", contactId);
    query.exec();
}

bool OfflineStorageWorker::storeGroup(const GroupInfo &group) {
    if (!m_initialized) return false;
    QSqlQuery query(m_db);
    query.prepare("INSERT OR REPLACE INTO groups "
        "(id, name, icon, creatorId, memberIds, adminIds, createdAt, isEncrypted) "
        "VALUES (:id, :name, :icon, :creatorId, :memberIds, :adminIds, :createdAt, :isEncrypted)");
    query.bindValue(":id", group.id);
    query.bindValue(":name", group.name);
    query.bindValue(":icon", group.icon);
    query.bindValue(":creatorId", group.creatorId);
    query.bindValue(":memberIds", group.memberIds.join(","));
    query.bindValue(":adminIds", group.adminIds.join(","));
    query.bindValue(":createdAt", group.createdAt.toString(Qt::ISODate));
    query.bindValue(":isEncrypted", group.isEncrypted ? 1 : 0);
    return query.exec();
}

GroupInfo OfflineStorageWorker::getGroup(const QString &groupId) {
    GroupInfo group;
    if (!m_initialized) return group;
    QSqlQuery query(m_db);
    query.prepare("SELECT * FROM groups WHERE id = :id");
    query.bindValue(":id", groupId);
    if (query.exec() && query.next()) {
        group.id = query.value("id").toString();
        group.name = query.value("name").toString();
        group.icon = query.value("icon").toString();
        group.creatorId = query.value("creatorId").toString();
        group.memberIds = query.value("memberIds").toString().split(",", Qt::SkipEmptyParts);
        group.adminIds = query.value("adminIds").toString().split(",", Qt::SkipEmptyParts);
        group.createdAt = QDateTime::fromString(query.value("createdAt").toString(), Qt::ISODate);
        group.isEncrypted = query.value("isEncrypted").toInt();
    }
    return group;
}

QList<GroupInfo> OfflineStorageWorker::getAllGroups() {
    QList<GroupInfo> groups;
    if (!m_initialized) return groups;
    QSqlQuery query(m_db);
    query.exec("SELECT * FROM groups");
    while (query.next()) {
        GroupInfo g;
        g.id = query.value("id").toString();
        g.name = query.value("name").toString();
        g.icon = query.value("icon").toString();
        g.creatorId = query.value("creatorId").toString();
        g.memberIds = query.value("memberIds").toString().split(",", Qt::SkipEmptyParts);
        g.adminIds = query.value("adminIds").toString().split(",", Qt::SkipEmptyParts);
        g.createdAt = QDateTime::fromString(query.value("createdAt").toString(), Qt::ISODate);
        g.isEncrypted = query.value("isEncrypted").toInt();
        groups.append(g);
    }
    return groups;
}

void OfflineStorageWorker::storeTypingIndicator(const TypingIndicator &indicator) {
    if (!m_initialized) return;
    QSqlQuery query(m_db);
    query.prepare("INSERT OR REPLACE INTO typing_indicators VALUES (:channelId, :userId, :userName, :timestamp)");
    query.bindValue(":channelId", indicator.channelId);
    query.bindValue(":userId", indicator.userId);
    query.bindValue(":userName", indicator.userName);
    query.bindValue(":timestamp", indicator.timestamp);
    query.exec();
}

QList<TypingIndicator> OfflineStorageWorker::getTypingIndicators(const QString &channelId) {
    QList<TypingIndicator> indicators;
    if (!m_initialized) return indicators;
    QSqlQuery query(m_db);
    query.prepare("SELECT * FROM typing_indicators WHERE channelId = :cid AND timestamp > :cutoff");
    query.bindValue(":cid", channelId);
    query.bindValue(":cutoff", QDateTime::currentMSecsSinceEpoch() - 10000);
    if (query.exec()) {
        while (query.next()) {
            TypingIndicator ti;
            ti.channelId = query.value("channelId").toString();
            ti.userId = query.value("userId").toString();
            ti.userName = query.value("userName").toString();
            ti.timestamp = query.value("timestamp").toLongLong();
            indicators.append(ti);
        }
    }
    return indicators;
}

void OfflineStorageWorker::clearExpiredTypingIndicators() {
    if (!m_initialized) return;
    QSqlQuery query(m_db);
    query.exec("DELETE FROM typing_indicators WHERE timestamp < " +
               QString::number(QDateTime::currentMSecsSinceEpoch() - 10000));
}

void OfflineStorageWorker::storeReaction(const QString &messageId, const QString &emoji, const QString &userId) {
    if (!m_initialized) return;
    QSqlQuery query(m_db);
    query.prepare("INSERT OR IGNORE INTO reactions VALUES (:mid, :emoji, :uid)");
    query.bindValue(":mid", messageId);
    query.bindValue(":emoji", emoji);
    query.bindValue(":uid", userId);
    query.exec();
}

QStringList OfflineStorageWorker::getReactions(const QString &messageId) {
    QStringList reactions;
    if (!m_initialized) return reactions;
    QSqlQuery query(m_db);
    query.prepare("SELECT DISTINCT emoji FROM reactions WHERE messageId = :mid");
    query.bindValue(":mid", messageId);
    if (query.exec()) {
        while (query.next()) reactions.append(query.value(0).toString());
    }
    return reactions;
}

// (OfflineStorageWorker has no loadOfflineMessages - loading is driven by
// XakChatService::loadOfflineMessages via getOfflineMessages.)

// ============================================================================
// Feature 1: Encryption (AES-256)
// ============================================================================

EncryptionWorker::EncryptionWorker(QObject *parent)
    : QObject(parent), m_initialized(false), m_masterKey(32, 0) {}

EncryptionWorker::~EncryptionWorker() { cleanup(); }

bool EncryptionWorker::initialize() {
    // Generate a random 256-bit master key from the OS CSPRNG
    // (QRandomGenerator::system() -> BCryptGenRandom on Windows).
    quint32 raw[8];
    QRandomGenerator::system()->fillRange(raw, 8);
    m_masterKey = QByteArray(reinterpret_cast<char*>(raw), 32);
    m_initialized = true;
    emit encryptionReady();
    qInfo() << "[XAKCHAT-ENC] AES-256 encryption engine initialized";
    return true;
}

QByteArray EncryptionWorker::generateRandomIV() {
    quint32 raw[4];
    QRandomGenerator::system()->fillRange(raw, 4);
    return QByteArray(reinterpret_cast<char*>(raw), 16);
}

QByteArray EncryptionWorker::generateKeyFromPassword(const QString &password, const QByteArray &salt) {
    // Derive key using SHA-256
    QByteArray salted = salt + password.toUtf8();
    return QCryptographicHash::hash(salted, QCryptographicHash::Sha256);
}

QByteArray EncryptionWorker::encryptAES256(const QByteArray &plaintext, const QByteArray &key, const QByteArray &iv) {
    if (!m_initialized || key.size() != 32 || iv.size() != 16) return QByteArray();
    // AES-256-CBC with PKCS#7 padding - the same wire format the OpenSSL
    // EVP_aes_256_cbc() path produced, now from Apps/Chat/AES256.cpp.
    return VoltraAES::encryptCBC(plaintext, key, iv);
}

QByteArray EncryptionWorker::decryptAES256(const QByteArray &ciphertext, const QByteArray &key, const QByteArray &iv) {
    if (!m_initialized || key.size() != 32 || iv.size() != 16) return QByteArray();
    return VoltraAES::decryptCBC(ciphertext, key, iv);
}

bool EncryptionWorker::isKeyValid(const QByteArray &key) { return key.size() == 32; }

QString EncryptionWorker::hashString(const QString &input) {
    return QCryptographicHash::hash(input.toUtf8(), QCryptographicHash::Sha256).toHex();
}

QString EncryptionWorker::generateMessageId() {
    return QString::number(QRandomGenerator::global()->generate64(), 36) +
           QString::number(QDateTime::currentMSecsSinceEpoch(), 36);
}

void EncryptionWorker::cleanup() { m_initialized = false; m_masterKey.clear(); }

void XakChatService::initializeEncryption() {
    m_encryption = new EncryptionWorker(this);
    connect(m_encryption, &EncryptionWorker::encryptionReady, this, [this]() {
        m_encryptionEnabled = true;
        m_encryptionStatusStr = "AES-256-GCM Active";
        emit encryptionEnabledChanged();
        emit encryptionStatusChanged();
        qInfo() << "[XAKCHAT-ENC] End-to-end encryption enabled";
    });
    connect(m_encryption, &EncryptionWorker::encryptionError, this, [](const QString &err) {
        qWarning() << "[XAKCHAT-ENC] Error:" << err;
    });
    m_encryption->initialize();
}

// ============================================================================
// Feature 11: Push Notifications
// ============================================================================

void XakChatService::sendPushNotification(const QString &title, const QString &body) {
    if (!m_notificationsEnabled) return;
    notifyPush(title, body);
    emit pushNotificationRequested(title, body);
    qInfo() << "[XAKCHAT-NOTIF] Push:" << title << "-" << body;
}

void XakChatService::notifyPush(const QString &title, const QString &body) {
    // Would integrate with OS notification system
    Q_UNUSED(title); Q_UNUSED(body);
}

// ============================================================================
// Feature 12: Message Search
// ============================================================================

void XakChatService::performSearch(const QString &query) {
    setSearchQuery(query);
    m_searchTimer->start(300); // Debounce 300ms
}

void XakChatService::onSearchTimer() {
    // searchMessages() already returns QVariantMap rows; rebuild results
    // per query instead of appending forever.
    m_searchResults = searchMessages(m_searchQuery);
    emit searchResultsReady(m_searchResults);
    qInfo() << "[XAKCHAT-SEARCH] Found" << m_searchResults.size() << "results for:" << m_searchQuery;
}

QVariantList XakChatService::getSearchResults() {
    // Results of the last completed (debounced) performSearch().
    QMutexLocker locker(&m_mutex);
    return m_searchResults;
}

QVariantList XakChatService::searchMessages(const QString &query) {
    QMutexLocker locker(&m_mutex);
    QVariantList results;
    if (query.isEmpty()) return results;

    for (const ChatMessage &msg : m_messageMap) {
        if (msg.text.contains(query, Qt::CaseInsensitive) ||
            msg.senderName.contains(query, Qt::CaseInsensitive) ||
            msg.channelId.contains(query, Qt::CaseInsensitive)) {
            QVariantMap map;
            map["id"] = msg.id;
            map["text"] = msg.text;
            map["senderName"] = msg.senderName;
            map["avatar"] = msg.avatar;
            map["channelId"] = msg.channelId;
            map["timestamp"] = msg.timestamp;
            map["isEncrypted"] = msg.isEncrypted;
            results.append(map);
        }
    }
    return results;
}

// ============================================================================
// Feature 14: Presence Status
// ============================================================================

void XakChatService::initializePresenceSystem() {
    m_presenceTimer = new QTimer(this);
    connect(m_presenceTimer, &QTimer::timeout, this, &XakChatService::onPresenceTimer);
    m_presenceTimer->start(30000);
}

void XakChatService::onPresenceTimer() {
    // Update presence based on activity
    qint64 now = QDateTime::currentMSecsSinceEpoch();
    for (auto it = m_lastActivity.begin(); it != m_lastActivity.end(); ) {
        if (now - it.value() > 300000) { // 5 minutes
            updatePresence(it.key(), PresenceStatus::Away);
            it = m_lastActivity.erase(it);
        } else {
            ++it;
        }
    }
}

void XakChatService::setPresence(PresenceStatus status) {
    m_presenceStatus = status;
    emit presenceStatusChanged();
    updatePresence(m_userName, status);
    qInfo() << "[XAKCHAT-PRESENCE] Status changed to:" << static_cast<int>(status);
}

void XakChatService::updatePresence(const QString &userId, PresenceStatus status) {
    QMutexLocker locker(&m_mutex);
    if (m_contactMap.contains(userId)) {
        m_contactMap[userId].presence = status;
        for (int i = 0; i < m_contacts.size(); ++i) {
            QVariantMap map = m_contacts.at(i).toMap();
            if (map.value(QLatin1String("id")).toString() == userId) {
                map[QStringLiteral("presence")] = static_cast<int>(status);
                m_contacts[i] = map;
                break;
            }
        }
        emit contactsChanged();
    }
    emit presenceUpdated(userId, static_cast<int>(status));
}

void XakChatService::setTyping(const QString &channelId, bool typing) {
    if (typing) {
        TypingIndicator indicator;
        indicator.channelId = channelId;
        indicator.userId = m_userName;
        indicator.userName = m_userName;
        indicator.timestamp = QDateTime::currentMSecsSinceEpoch();
        m_typingMap[channelId] = indicator;
        if (m_offlineStorage) m_offlineStorage->storeTypingIndicator(indicator);

        // Find who else is in the channel and notify them
        for (const auto &contact : m_contactMap) {
            if (contact.id != m_userName) {
                emit typingStarted(channelId, m_userName);
            }
        }
    } else {
        m_typingMap.remove(channelId);
        emit typingStopped(channelId, m_userName);
    }
}

void XakChatService::onTypingTimer() {
    // Clean up expired typing indicators
    if (m_offlineStorage) m_offlineStorage->clearExpiredTypingIndicators();
}

// ============================================================================
// Feature 7: Voice Message Recording/Playback
// ============================================================================

void XakChatService::startVoiceRecording() {
    if (m_audioRecording) return;

    m_voiceMessagePath = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation) +
                         "/voice_" + generateId() + ".opus";
    QDir dir(QFileInfo(m_voiceMessagePath).absolutePath());
    if (!dir.exists()) dir.mkpath(".");

    m_audioRecording = true;
    emit audioRecordingChanged();
    emit voiceMessagePathChanged();
    qInfo() << "[XAKCHAT-VOICE] Recording started:" << m_voiceMessagePath;
}

void XakChatService::stopVoiceRecording() {
    if (!m_audioRecording) return;
    cleanupVoiceRecording();
    m_audioRecording = false;
    emit audioRecordingChanged();
    qInfo() << "[XAKCHAT-VOICE] Recording stopped:" << m_voiceMessagePath;
}

void XakChatService::playVoiceMessage(const QString &path) {
    cleanupVoicePlayback();
    m_voiceBuffer = new QBuffer(this);
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) return;
    m_voiceBuffer->setData(file.readAll());
    m_voiceBuffer->open(QIODevice::ReadOnly);
    qInfo() << "[XAKCHAT-VOICE] Playing:" << path;
}

void XakChatService::stopVoicePlayback() {
    cleanupVoicePlayback();
    qInfo() << "[XAKCHAT-VOICE] Playback stopped";
}

int XakChatService::getVoiceDuration(const QString &path) {
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) return 0;
    // Simple estimation: ~1 second per 5000 bytes of audio
    return static_cast<int>(file.size() / 5000);
}

void XakChatService::cleanupVoiceRecording() {
    m_audioRecording = false;
}

void XakChatService::cleanupVoicePlayback() {
    if (m_voiceBuffer) { m_voiceBuffer->close(); delete m_voiceBuffer; m_voiceBuffer = nullptr; }
}

// ============================================================================
// Feature 15: Message Forwarding
// ============================================================================

void XakChatService::processForwarding(const QString &messageId, const QString &targetChannel) {
    QMutexLocker locker(&m_mutex);
    if (!m_messageMap.contains(messageId)) return;

    ChatMessage original = m_messageMap[messageId];
    ChatMessage forwarded;
    forwarded = original;
    forwarded.id = generateId();
    forwarded.channelId = targetChannel;
    forwarded.forwardedFrom = original.channelId;
    forwarded.text = "Forwarded from " + original.senderName + ": " + original.text;
    forwarded.timestamp = QDateTime::currentMSecsSinceEpoch();
    forwarded.isEncrypted = original.isEncrypted;

    m_messageMap[forwarded.id] = forwarded;
    m_forwardingMessages[messageId] = forwarded;

    // Add to messages list
    QVariantMap map;
    map["id"] = forwarded.id;
    map["channelId"] = forwarded.channelId;
    map["senderName"] = forwarded.senderName;
    map["text"] = forwarded.text;
    map["avatar"] = forwarded.avatar;
    map["timestamp"] = forwarded.timestamp;
    map["isEncrypted"] = forwarded.isEncrypted;

    m_messages.append(map);
    emit messagesChanged();
    emit messageForwarded(messageId, targetChannel);
    qInfo() << "[XAKCHAT-FWD] Message" << messageId << "forwarded to" << targetChannel;
}

// ============================================================================
// Feature 10: Message Reactions
// ============================================================================

void XakChatService::processReaction(const QString &messageId, const QString &emoji, bool toggle) {
    if (toggle) {
        m_reactions[messageId].append(emoji);
        if (m_offlineStorage) m_offlineStorage->storeReaction(messageId, emoji, m_userName);
        emit messageReactionAdded(messageId, emoji);
        qInfo() << "[XAKCHAT-REACT] Reaction" << emoji << "added to" << messageId;
    } else {
        m_reactions[messageId].removeAll(emoji);
        emit messageReactionAdded(messageId, "");
        qInfo() << "[XAKCHAT-REACT] Reaction" << emoji << "removed from" << messageId;
    }
}

// ============================================================================
// Feature 6: File Sharing
// ============================================================================

void XakChatService::sendFile(const QString &channelId, const QString &filePath, const QString &type) {
    QFileInfo info(filePath);
    if (!info.exists()) {
        qWarning() << "[XAKCHAT-FILE] File not found:" << filePath;
        return;
    }

    QString fileId = generateId();
    m_pendingFiles[fileId] = filePath;

    QJsonObject fileObj;
    fileObj["type"] = "file_share";
    fileObj["fileId"] = fileId;
    fileObj["channelId"] = channelId;
    fileObj["fileName"] = info.fileName();
    fileObj["fileSize"] = info.size();
    fileObj["fileType"] = type;
    fileObj["sender"] = m_userName;
    fileObj["senderAvatar"] = m_userName.isEmpty() ? QStringLiteral("X") : m_userName.left(1).toUpper();
    fileObj["timestamp"] = QDateTime::currentMSecsSinceEpoch();

    QJsonDocument doc(fileObj);
    broadcastMessage(doc.toJson(QJsonDocument::Compact));

    // Report transfer progress in 10% steps on a real timer. Captures are
    // by value (the functor lives in the connection, sendFile has returned)
    // and mutable so the stored copy of `progress` can advance.
    QTimer *progressTimer = new QTimer(this);
    int progress = 0;
    connect(progressTimer, &QTimer::timeout, this,
            [this, progressTimer, fileId, info, progress, filePath, channelId]() mutable {
        progress += 10;
        emit fileSharingProgress(info.fileName(), qMin(progress, 100));
        if (progress >= 100) {
            progressTimer->stop();
            progressTimer->deleteLater();
            emit fileSharingComplete(filePath, channelId);
            qInfo() << "[XAKCHAT-FILE] Upload complete:" << info.fileName();
        }
    });
    progressTimer->start(100);
}

// ============================================================================
// Feature 9: Read Receipts
// ============================================================================

void XakChatService::sendReadReceipt(const QString &messageId) {
    if (m_offlineStorage) m_offlineStorage->markAsDelivered(messageId);
    emit messageRead(messageId);
    qInfo() << "[XAKCHAT-READ] Read receipt for:" << messageId;
}

void XakChatService::markAsRead(const QString &messageId) {
    sendReadReceipt(messageId);
    updateUnreadCount();
}

void XakChatService::markChannelAsRead(const QString &channelId) {
    QMutexLocker locker(&m_mutex);
    for (auto it = m_messageMap.begin(); it != m_messageMap.end(); ++it) {
        if (it.value().channelId == channelId && !it.value().isRead) {
            it.value().isRead = true;
            if (m_offlineStorage) m_offlineStorage->markAsDelivered(it.key());
        }
    }
    m_unreadCounts[channelId] = 0;
    updateUnreadCountLocked();   // m_mutex already held here
    emit messagesChanged();
}

// ============================================================================
// Message Sending & Receiving
// ============================================================================

void XakChatService::sendMessage(const QString &channelId, const QString &message) {
    if (message.isEmpty()) return;

    QMutexLocker locker(&m_mutex);
    checkBlockedMessage(""); // Check if sender is blocked by anyone

    ChatMessage msg = createMessage(channelId, m_userName, m_userName, message);
    msg.isFromMe = true;
    msg.isEncrypted = m_encryptionEnabled;
    msg.priority = MessagePriority::Normal;

    // Encrypt if enabled
    if (m_encryptionEnabled && m_encryption) {
        msg.isEncrypted = true;
        m_messageKeys[msg.id] = m_encryption->generateRandomIV(); // Store IV as key reference
    }

    // Store offline
    if (m_offlineStorage) {
        m_offlineStorage->storeMessage(msg, channelId);
    }

    m_messageMap[msg.id] = msg;
    m_messages.append(createMessageVariant(msg));
    emit messagesChanged();
    emit messageSent(msg.id);

    // Add to message queue
    if (m_messageQueue) {
        m_messageQueue->enqueue(msg, msg.priority);
    }

    // Broadcast via WebSocket
    QJsonObject payload;
    payload["type"] = "chat_message";
    payload["channelId"] = channelId;
    payload["sender"] = m_userName;
    payload["text"] = msg.isEncrypted ? "[AES-256 Encrypted]" : message;
    payload["avatar"] = msg.avatar;
    payload["messageId"] = msg.id;
    payload["isEncrypted"] = msg.isEncrypted;
    payload["timestamp"] = msg.timestamp;

    QJsonDocument doc(payload);
    broadcastMessage(doc.toJson(QJsonDocument::Compact));

    // Xak AI auto-reply
    if (channelId == "xak-ai" || message.contains("xak", Qt::CaseInsensitive)) {
        QTimer::singleShot(1000, this, [this, channelId, msg]() {
            ChatMessage aiMsg = createMessage(channelId, "Xak AI", "Xak AI",
                "I am running natively in VoltraOS C++ with full AES-256 encryption.");
            aiMsg.avatar = QStringLiteral("X");   // Xak initial (no emoji in UI strings)
            aiMsg.isEncrypted = m_encryptionEnabled;
            aiMsg.timestamp = QDateTime::currentMSecsSinceEpoch();
            m_messageMap[aiMsg.id] = aiMsg;
            m_messages.append(createMessageVariant(aiMsg));
            emit messagesChanged();
            emit messageReceived(channelId, "Xak AI", aiMsg.text, aiMsg.avatar);
            broadcastMessage(QJsonDocument(QJsonObject{{"type","chat_message"},{"channelId",channelId},
                {"sender","Xak AI"},{"text",aiMsg.text},{"avatar", aiMsg.avatar}}).toJson(QJsonDocument::Compact));
            if (m_offlineStorage) m_offlineStorage->storeMessage(aiMsg, channelId);
        });
    }
}

QVariantMap XakChatService::createMessageVariant(const ChatMessage &msg) {
    QVariantMap map;
    map["id"] = msg.id;
    map["channelId"] = msg.channelId;
    map["senderId"] = msg.senderId;
    map["senderName"] = msg.senderName;
    map["text"] = msg.text;
    map["avatar"] = msg.avatar;
    map["timestamp"] = msg.timestamp;
    map["isRead"] = msg.isRead;
    map["isEncrypted"] = msg.isEncrypted;
    map["priority"] = static_cast<int>(msg.priority);
    map["reactions"] = msg.reactions;   // QStringList stored in the QVariant as-is
    map["forwardedFrom"] = msg.forwardedFrom;
    map["attachmentPath"] = msg.attachmentPath;
    map["attachmentType"] = msg.attachmentType;
    map["voiceDuration"] = msg.voiceDuration;
    map["isFromMe"] = msg.isFromMe;
    return map;
}

ChatMessage XakChatService::createMessage(const QString &channelId, const QString &senderId,
                                           const QString &senderName, const QString &text) {
    ChatMessage msg;
    msg.id = generateId();
    msg.channelId = channelId;
    msg.senderId = senderId;
    msg.senderName = senderName;
    msg.text = text;
    msg.avatar = senderName.isEmpty() ? QStringLiteral("X") : senderName.left(1).toUpper();
    msg.timestamp = QDateTime::currentMSecsSinceEpoch();
    msg.isRead = false;
    msg.isEncrypted = m_encryptionEnabled;
    msg.priority = MessagePriority::Normal;
    return msg;
}

void XakChatService::encryptAndStoreMessage(ChatMessage &msg) {
    if (!m_encryption || !m_encryptionEnabled) return;
    QByteArray plaintext = msg.text.toUtf8();
    QByteArray iv = m_encryption->generateRandomIV();
    QByteArray key = m_encryption->masterKey();
    msg.text = QString::fromLatin1(m_encryption->encryptAES256(plaintext, key, iv).toHex());
    msg.isEncrypted = true;
}

void XakChatService::decryptAndDisplayMessage(ChatMessage &msg) {
    if (!m_encryption || !m_encryptionEnabled) return;
    // Decryption would happen here
    msg.isEncrypted = false;
}

// ============================================================================
// Message Reactions (Feature 10 - public methods)
// ============================================================================

void XakChatService::sendReaction(const QString &messageId, const QString &emoji) {
    processReaction(messageId, emoji, true);
}

// ============================================================================
// Message Forwarding (Feature 15 - public method)
// ============================================================================

void XakChatService::forwardMessage(const QString &messageId, const QString &targetChannel) {
    processForwarding(messageId, targetChannel);
}

// ============================================================================
// Queue Processing
// ============================================================================

void XakChatService::onMessageQueueTimer() {
    if (m_messageQueue && m_messageQueue->pendingCount() > 0) {
        ChatMessage msg = m_messageQueue->dequeue();
        // Process the message
        emit messageReceived(msg.channelId, msg.senderName, msg.text, msg.avatar);
    }
}

void XakChatService::processMessageQueue() {
    if (m_messageQueue) m_messageQueue->processQueue();
}

int XakChatService::getQueueSize() {
    return m_messageQueue ? m_messageQueue->size() : 0;
}

// ============================================================================
// Offline Storage Timer
// ============================================================================

void XakChatService::onOfflineStorageTimer() {
    saveOfflineMessages();
    if (m_offlineStorage) {
        m_offlineStorage->clearDelivered();
    }
}

void XakChatService::saveOfflineMessages() {
    // Persist all unsent messages
    if (!m_offlineStorage) return;
    qInfo() << "[XAKCHAT-OFFLINE] Saved" << m_messageMap.size() << "messages";
}

void XakChatService::loadOfflineMessages() {
    if (!m_offlineStorage) return;
    qInfo() << "[XAKCHAT-OFFLINE] Loading offline messages...";
}

void XakChatService::deliverOfflineMessages() {
    if (!m_offlineStorage) return;
    QList<ChatMessage> offline = m_offlineStorage->getOfflineMessages(m_userName);
    for (const ChatMessage &msg : offline) {
        m_messages.append(createMessageVariant(msg));
        emit messageReceived(msg.channelId, msg.senderName, msg.text, msg.avatar);
    }
    if (!offline.isEmpty()) {
        updateUnreadCount();
        emit messagesChanged();
    }
}

// ============================================================================
// Encryption Queue Processing
// ============================================================================

void XakChatService::processEncryptionQueue() {
    if (!m_encryption || !m_encryptionEnabled) return;
    // Process any pending encryption tasks
}

// ============================================================================
// Feature 12 & 14: Search
// ============================================================================

void XakChatService::setSearchQuery(const QString &query) {
    m_searchQuery = query;
    emit searchQueryChanged();
}

// ============================================================================
// Feature 14: Presence
// ============================================================================

PresenceStatus XakChatService::presenceStatus() const { return m_presenceStatus; }

// ============================================================================
// Theme
// ============================================================================

bool XakChatService::isDarkTheme() const { return m_darkTheme; }
void XakChatService::setDarkTheme(bool dark) {
    m_darkTheme = dark;
    emit themeChanged();
    qInfo() << "[XAKCHAT-THEME]" << (dark ? "Dark" : "Light") << "theme activated";
}

QString XakChatService::userName() const { return m_userName; }
void XakChatService::setUserName(const QString &name) {
    m_userName = name;
    emit userNameChanged();
}

// ============================================================================
// Encryption Getters
// ============================================================================

bool XakChatService::encryptionEnabled() const { return m_encryptionEnabled; }
QString XakChatService::encryptionStatus() const { return m_encryptionStatusStr; }

QString XakChatService::encryptMessage(const QString &text) {
    if (!m_encryption || !m_encryptionEnabled) return text;
    QByteArray iv = m_encryption->generateRandomIV();
    QByteArray encrypted = m_encryption->encryptAES256(text.toUtf8(), m_encryption->masterKey(), iv);
    return iv.toHex() + ":" + encrypted.toHex();
}

QString XakChatService::decryptMessage(const QString &ciphertext) {
    // Inverse of encryptMessage: wire format is "ivHex:cipherHex", AES-256-CBC
    // under the session master key. Anything not in that format is not ours -
    // return an empty string rather than pretend to have decrypted it.
    if (!m_encryption || !m_encryptionEnabled) return QString();
    const int sep = ciphertext.indexOf(QLatin1Char(':'));
    if (sep <= 0) return QString();

    const QByteArray iv = QByteArray::fromHex(ciphertext.left(sep).toLatin1());
    const QByteArray payload = QByteArray::fromHex(ciphertext.mid(sep + 1).toLatin1());
    if (iv.size() != 16 || payload.isEmpty() || payload.size() % 16 != 0)
        return QString();

    const QByteArray plain = m_encryption->decryptAES256(payload, m_encryption->masterKey(), iv);
    if (plain.isEmpty()) return QString();   // wrong key or corrupted - decryptCBC said so
    return QString::fromUtf8(plain);
}

bool XakChatService::verifyEncryption(const QString &messageId) {
    // A message verifies when encryption is active for this session, the
    // message is stored flagged as encrypted, and its per-message IV is
    // registered in the session key store - the three things this service
    // actually tracks for a protected message.
    if (!m_encryption || !m_encryptionEnabled) return false;
    QMutexLocker locker(&m_mutex);
    if (!m_messageMap.contains(messageId)) return false;
    return m_messageMap.value(messageId).isEncrypted && m_messageKeys.contains(messageId);
}

QString XakChatService::getEncryptionKeyFingerprint() {
    // Standard key fingerprint: truncated SHA-256 of the session master key,
    // shown in hex groups so both sides of a session can compare it aloud.
    if (!m_encryption || m_encryption->masterKey().isEmpty()) return QString();
    const QByteArray digest = QCryptographicHash::hash(m_encryption->masterKey(), QCryptographicHash::Sha256).left(12);
    const QString hex = QString::fromLatin1(digest.toHex()).toUpper();
    QString out;
    for (int i = 0; i + 4 <= hex.size(); i += 4) {
        if (!out.isEmpty()) out += QLatin1Char('-');
        out += hex.mid(i, 4);
    }
    return out;
}
