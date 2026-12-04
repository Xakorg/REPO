#ifndef XAKCHAT_SERVICE_H
#define XAKCHAT_SERVICE_H

#include <QObject>
#include <QString>
#include <QVariantList>
#include <QVariantMap>
#include <QWebSocketServer>
#include <QWebSocket>
#include <QList>
#include <QTimer>
#include <QDateTime>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QMutex>
#include <QThreadPool>
#include <QRunnable>
#include <QQueue>
#include <QSqlDatabase>
#include <QSqlQuery>
#include <QSqlError>
#include <QSqlQuery>
#include <QSqlError>
#include <QFile>
#include <QDir>
#include <QElapsedTimer>
#include <QCryptographicHash>
#include <QAudioInput>
#include <QAudioOutput>
#include <QMediaRecorder>
#include <QBuffer>
#include <QUrl>
#include <QLocale>
#include <QSettings>

// AES-256 for message encryption - self-contained FIPS-197/CBC implementation
// (the MinGW toolchain ships no OpenSSL; see Apps/Chat/AES256.h).
#include "AES256.h"

// ----------------------------------------------------------------------------
// VoltraOS - Native XakChat Backend Service (Expanded)
// ----------------------------------------------------------------------------
// Full-featured C++ chat engine with:
//   1. End-to-end AES-256 encryption
//   2. Priority message queue
//   3. Offline message storage (SQLite)
//   4. Contact list management
//   5. Group chat support
//   6. File sharing
//   7. Voice message recording/playback
//   8. Typing indicators
//   9. Read receipts
//  10. Message reactions (emoji)
//  11. Push notifications
//  12. Message search
//  13. Block list
//  14. Presence status
//  15. Message forwarding
// ----------------------------------------------------------------------------

// Forward declarations
class EncryptionWorker;
class MessageQueueWorker;
class OfflineStorageWorker;
class SearchWorker;

// Priority levels for messages
enum class MessagePriority : int {
    Low = 0,
    Normal = 1,
    High = 2,
    Urgent = 3
};
Q_DECLARE_METATYPE(MessagePriority)

// Presence status enum
enum class PresenceStatus : int {
    Offline = 0,
    Online = 1,
    Away = 2,
    Busy = 3,
    Typing = 4
};
Q_DECLARE_METATYPE(PresenceStatus)

// Message structure
struct ChatMessage {
    QString id;
    QString channelId;
    QString senderId;
    QString senderName;
    QString text;
    QString avatar;
    qint64 timestamp;
    bool isRead;
    bool isEncrypted;
    MessagePriority priority;
    QStringList reactions;
    QString forwardedFrom;
    QString attachmentPath;
    QString attachmentType; // "image", "document", "voice"
    qint64 voiceDuration;
    bool isFromMe;

    ChatMessage() : timestamp(QDateTime::currentMSecsSinceEpoch()), isRead(false),
                    isEncrypted(false), priority(MessagePriority::Normal),
                    voiceDuration(0), isFromMe(false) {}
};
Q_DECLARE_METATYPE(ChatMessage)

// Contact structure
struct ContactInfo {
    QString id;
    QString name;
    QString avatar;
    QString status;
    PresenceStatus presence;
    bool isBlocked;
    bool isOnline;
    QString lastSeen;
    QDateTime lastSeenTime;
    QString publicKey; // For E2E encryption

    ContactInfo() : presence(PresenceStatus::Offline), isBlocked(false), isOnline(false) {}
};

// Group structure
struct GroupInfo {
    QString id;
    QString name;
    QString icon;
    QString creatorId;
    QStringList memberIds;
    QStringList adminIds;
    QDateTime createdAt;
    bool isEncrypted;
};

// Typing indicator structure
struct TypingIndicator {
    QString channelId;
    QString userId;
    QString userName;
    qint64 timestamp;
};

// Offline message structure
struct OfflineMessage {
    QString id;
    QString recipientId;
    QString channelId;
    ChatMessage message;
    bool delivered;
    qint64 createdAt;
};

// Encryption helper class
class EncryptionWorker : public QObject {
    Q_OBJECT
public:
    explicit EncryptionWorker(QObject *parent = nullptr);
    ~EncryptionWorker();

    QByteArray encryptAES256(const QByteArray &plaintext, const QByteArray &key, const QByteArray &iv);
    QByteArray decryptAES256(const QByteArray &ciphertext, const QByteArray &key, const QByteArray &iv);
    QByteArray generateKeyFromPassword(const QString &password, const QByteArray &salt);
    QByteArray generateRandomIV();
    bool isKeyValid(const QByteArray &key);
    QString hashString(const QString &input);
    QString generateMessageId();
    bool initialize();
    void cleanup();
    // The session master key this worker generated in initialize() - the
    // service needs it for per-message encrypt/decrypt/fingerprint.
    QByteArray masterKey() const { return m_masterKey; }

signals:
    void encryptionReady();
    void encryptionError(const QString &error);

private:
    bool m_initialized;
    QByteArray m_masterKey;
    QMutex m_mutex;
};

// Priority Message Queue
class MessageQueueItem {
public:
    ChatMessage message;
    MessagePriority priority;
    qint64 enqueueTime;

    MessageQueueItem(const ChatMessage &msg, MessagePriority pri)
        : message(msg), priority(pri), enqueueTime(QDateTime::currentMSecsSinceEpoch()) {}

    bool operator<(const MessageQueueItem &other) const {
        return static_cast<int>(priority) < static_cast<int>(other.priority);
    }
};

class MessageQueueWorker : public QObject {
    Q_OBJECT
public:
    explicit MessageQueueWorker(QObject *parent = nullptr);
    ~MessageQueueWorker();

    void enqueue(const ChatMessage &msg, MessagePriority priority = MessagePriority::Normal);
    ChatMessage dequeue();
    int size() const;
    int size(MessagePriority priority) const;
    void clear();
    QList<ChatMessage> getAll() const;
    void requeueUnsent(const QList<ChatMessage> &messages);
    int pendingCount() const;
    void setMaxQueueSize(int size);
    void processQueue();

signals:
    void messageQueued(const ChatMessage &msg);
    void messageDequeued(const ChatMessage &msg);
    void queueSizeChanged(int size);

private:
    // One FIFO per priority band - the band itself carries the priority, so
    // within a band plain FIFO order is the correct semantics. (Qt has no
    // QPriorityQueue; QQueue's enqueue/dequeue/isEmpty/size API is what the
    // worker code uses.)
    QQueue<MessageQueueItem> m_highPriorityQueue;
    QQueue<MessageQueueItem> m_normalPriorityQueue;
    QQueue<MessageQueueItem> m_lowPriorityQueue;
    mutable QMutex m_mutex;
    int m_maxQueueSize;
    int m_totalQueued;
};

// Offline message storage using SQLite
class OfflineStorageWorker : public QObject {
    Q_OBJECT
public:
    explicit OfflineStorageWorker(QObject *parent = nullptr);
    ~OfflineStorageWorker();

    bool initialize(const QString &dbPath);
    void storeMessage(const ChatMessage &msg, const QString &recipientId);
    QList<ChatMessage> getOfflineMessages(const QString &recipientId);
    void markAsDelivered(const QString &messageId);
    int pendingCount(const QString &recipientId);
    void clearDelivered();
    bool storeContact(const ContactInfo &contact);
    ContactInfo getContact(const QString &contactId);
    QList<ContactInfo> getAllContacts();
    void updateContactPresence(const QString &contactId, PresenceStatus status);
    bool storeGroup(const GroupInfo &group);
    GroupInfo getGroup(const QString &groupId);
    QList<GroupInfo> getAllGroups();
    void storeTypingIndicator(const TypingIndicator &indicator);
    QList<TypingIndicator> getTypingIndicators(const QString &channelId);
    void clearExpiredTypingIndicators();
    void storeReaction(const QString &messageId, const QString &emoji, const QString &userId);
    QStringList getReactions(const QString &messageId);

private:
    bool createTables();
    QSqlDatabase m_db;
    bool m_initialized;
    QMutex m_mutex;
};

// Search worker for message search. QRunnable is not a QObject, so the
// QObject base comes first (moc requires it) and QRunnable follows - the
// standard Qt pattern for a signal-emitting pool task.
class SearchWorker : public QObject, public QRunnable {
    Q_OBJECT
public:
    explicit SearchWorker(QObject *parent = nullptr);
    void run() override;

    void searchInMessages(const QList<ChatMessage> &messages, const QString &query);
    QList<ChatMessage> searchResults() const;

signals:
    void searchComplete(QList<ChatMessage> results);

private:
    QList<ChatMessage> m_messages;
    QString m_query;
    QList<ChatMessage> m_results;
};

// Main XakChatService class
class XakChatService : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantList servers READ servers NOTIFY serversChanged)
    Q_PROPERTY(QString activeServer READ activeServer WRITE setActiveServer NOTIFY activeServerChanged)
    Q_PROPERTY(QVariantList currentChannels READ currentChannels NOTIFY currentChannelsChanged)
    Q_PROPERTY(QVariantList contacts READ contacts NOTIFY contactsChanged)
    Q_PROPERTY(QVariantList groups READ groups NOTIFY groupsChanged)
    Q_PROPERTY(QVariantList blockedContacts READ blockedContacts NOTIFY blockedContactsChanged)
    Q_PROPERTY(QVariantList messages READ messages NOTIFY messagesChanged)
    Q_PROPERTY(QVariantList typingUsers READ typingUsers NOTIFY typingUsersChanged)
    Q_PROPERTY(QString searchQuery READ searchQuery WRITE setSearchQuery NOTIFY searchQueryChanged)
    Q_PROPERTY(QString activeChannel READ activeChannel WRITE setActiveChannel NOTIFY activeChannelChanged)
    Q_PROPERTY(bool isDarkTheme READ isDarkTheme WRITE setDarkTheme NOTIFY themeChanged)
    Q_PROPERTY(QString userName READ userName WRITE setUserName NOTIFY userNameChanged)
    Q_PROPERTY(int unreadCount READ unreadCount NOTIFY unreadCountChanged)
    Q_PROPERTY(bool encryptionEnabled READ encryptionEnabled NOTIFY encryptionEnabledChanged)
    Q_PROPERTY(QString encryptionStatus READ encryptionStatus NOTIFY encryptionStatusChanged)
    Q_PROPERTY(bool notificationsEnabled READ notificationsEnabled WRITE setNotificationsEnabled NOTIFY notificationsChanged)
    Q_PROPERTY(bool audioRecording READ audioRecording NOTIFY audioRecordingChanged)
    Q_PROPERTY(QString voiceMessagePath READ voiceMessagePath NOTIFY voiceMessagePathChanged)
    Q_PROPERTY(PresenceStatus presenceStatus READ presenceStatus NOTIFY presenceStatusChanged)

public:
    explicit XakChatService(QObject *parent = nullptr);
    ~XakChatService();

    // Core properties
    QVariantList servers() const;
    QString activeServer() const;
    void setActiveServer(const QString &serverId);
    QVariantList currentChannels() const;

    // Contact management (Feature 4)
    QVariantList contacts() const;
    Q_INVOKABLE void addContact(const QString &id, const QString &name, const QString &avatar);
    Q_INVOKABLE void removeContact(const QString &contactId);
    Q_INVOKABLE void updateContactStatus(const QString &contactId, const QString &status);
    Q_INVOKABLE QVariantMap getContactInfo(const QString &contactId);
    Q_INVOKABLE bool isContactBlocked(const QString &contactId);

    // Group chat support (Feature 5)
    QVariantList groups() const;
    Q_INVOKABLE void createGroup(const QString &name, const QString &icon, const QStringList &memberIds);
    Q_INVOKABLE void leaveGroup(const QString &groupId);
    Q_INVOKABLE void addGroupMember(const QString &groupId, const QString &memberId);
    Q_INVOKABLE void removeGroupMember(const QString &groupId, const QString &memberId);
    Q_INVOKABLE void promoteToAdmin(const QString &groupId, const QString &memberId);
    Q_INVOKABLE QVariantMap getGroupInfo(const QString &groupId);

    // Block list (Feature 13)
    QVariantList blockedContacts() const;
    Q_INVOKABLE void blockContact(const QString &contactId);
    Q_INVOKABLE void unblockContact(const QString &contactId);
    Q_INVOKABLE bool isBlocked(const QString &contactId);

    // Message properties
    QVariantList messages() const;
    QVariantList typingUsers() const;
    int unreadCount() const;
    void setActiveChannel(const QString &channelId);
    QString activeChannel() const;

    // Theme
    bool isDarkTheme() const;
    void setDarkTheme(bool dark);

    // User
    QString userName() const;
    void setUserName(const QString &name);

    // Search (Feature 12)
    QString searchQuery() const;
    void setSearchQuery(const QString &query);
    Q_INVOKABLE void performSearch(const QString &query);
    Q_INVOKABLE QVariantList getSearchResults();

    // Notifications (Feature 11)
    bool notificationsEnabled() const;
    void setNotificationsEnabled(bool enabled);
    Q_INVOKABLE void sendPushNotification(const QString &title, const QString &body);

    // Voice messages (Feature 7)
    bool audioRecording() const;
    QString voiceMessagePath() const;
    Q_INVOKABLE void startVoiceRecording();
    Q_INVOKABLE void stopVoiceRecording();
    Q_INVOKABLE void playVoiceMessage(const QString &path);
    Q_INVOKABLE void stopVoicePlayback();
    Q_INVOKABLE int getVoiceDuration(const QString &path);

    // Presence (Feature 14)
    PresenceStatus presenceStatus() const;
    Q_INVOKABLE void setPresence(PresenceStatus status);
    Q_INVOKABLE void setTyping(const QString &channelId, bool typing);

    // Encryption (Feature 1)
    bool encryptionEnabled() const;
    QString encryptionStatus() const;
    Q_INVOKABLE QString encryptMessage(const QString &text);
    Q_INVOKABLE QString decryptMessage(const QString &ciphertext);
    Q_INVOKABLE bool verifyEncryption(const QString &messageId);
    Q_INVOKABLE QString getEncryptionKeyFingerprint();

    // Message actions
    Q_INVOKABLE void sendMessage(const QString &channelId, const QString &message);
    Q_INVOKABLE void sendFile(const QString &channelId, const QString &filePath, const QString &type);
    Q_INVOKABLE void sendReaction(const QString &messageId, const QString &emoji);
    Q_INVOKABLE void sendReadReceipt(const QString &messageId);
    Q_INVOKABLE void forwardMessage(const QString &messageId, const QString &targetChannel);
    Q_INVOKABLE void markAsRead(const QString &messageId);
    Q_INVOKABLE void markChannelAsRead(const QString &channelId);

    // Message queue (Feature 2)
    Q_INVOKABLE int getQueueSize();
    Q_INVOKABLE void processMessageQueue();

    // Search messages (Feature 12)
    Q_INVOKABLE QVariantList searchMessages(const QString &query);

signals:
    void serversChanged();
    void activeServerChanged();
    void currentChannelsChanged();
    void contactsChanged();
    void groupsChanged();
    void blockedContactsChanged();
    void messagesChanged();
    void typingUsersChanged();
    void searchQueryChanged();
    void activeChannelChanged();
    void themeChanged();
    void userNameChanged();
    void unreadCountChanged();
    void encryptionEnabledChanged();
    void encryptionStatusChanged();
    void notificationsChanged();
    void audioRecordingChanged();
    void voiceMessagePathChanged();
    void presenceStatusChanged();

    // Voice signals
    void voiceStateChanged(bool inCall, const QString &channelName, bool isMuted, bool isDeafened);

    // Message signals
    void messageReceived(const QString &channelId, const QString &sender, const QString &text, const QString &avatar);
    void messageSent(const QString &messageId);
    void messageDelivered(const QString &messageId);
    void messageRead(const QString &messageId);
    void messageReactionAdded(const QString &messageId, const QString &emoji);
    void messageForwarded(const QString &messageId, const QString &targetChannel);
    void typingStarted(const QString &channelId, const QString &userName);
    void typingStopped(const QString &channelId, const QString &userName);

    // Encryption signals
    void encryptionStatusChangedExternally(const QString &status);
    void encryptedMessageReceived(const QString &channelId, const QString &sender, const QString &decryptedText);

    // Push notification signal
    void pushNotificationRequested(const QString &title, const QString &body);

    // File sharing signals
    void fileSharingProgress(const QString &fileName, int percentage);
    void fileSharingComplete(const QString &filePath, const QString &channelId);

    // Search signals
    void searchResultsReady(QVariantList results);

    // Group signals
    void groupCreated(const QVariantMap &group);
    void groupMemberJoined(const QString &groupId, const QString &memberId);

    // Typing signals
    void presenceUpdated(const QString &userId, int status);

private slots:
    void onNewConnection();
    void processTextMessage(const QString &message);
    void socketDisconnected();
    void onMessageQueueTimer();
    void onOfflineStorageTimer();
    void onPresenceTimer();
    void processEncryptionQueue();
    void onTypingTimer();
    void onSearchTimer();

private:
    void populateSeedData();
    void updateChannelsForServer();
    void broadcastMessage(const QString &message);
    void loadOfflineMessages();
    void saveOfflineMessages();
    void updateUnreadCount();
    void updateUnreadCountLocked(); // caller must hold m_mutex
    void deliverOfflineMessages();
    void initializeEncryption();
    void initializeMessageQueue();
    void initializeOfflineStorage();
    void initializePresenceSystem();
    void updatePresence(const QString &userId, PresenceStatus status);
    void notifyPush(const QString &title, const QString &body);
    QString generateId();
    ChatMessage createMessage(const QString &channelId, const QString &senderId,
                               const QString &senderName, const QString &text);
    QVariantMap createMessageVariant(const ChatMessage &msg);
    void encryptAndStoreMessage(ChatMessage &msg);
    void decryptAndDisplayMessage(ChatMessage &msg);
    void processReaction(const QString &messageId, const QString &emoji, bool toggle);
    void cleanupVoiceRecording();
    void cleanupVoicePlayback();
    void processForwarding(const QString &messageId, const QString &targetChannel);
    void checkBlockedMessage(const QString &senderId);

    // Server data
    QVariantList m_servers;
    QString m_activeServer;
    QVariantList m_currentChannels;

    // Contacts (Feature 4)
    QVariantList m_contacts;
    QHash<QString, ContactInfo> m_contactMap;
    QHash<QString, GroupInfo> m_groupMap;
    QVariantList m_groups;

    // Block list (Feature 13)
    QHash<QString, bool> m_blockedMap;
    QVariantList m_blockedList;

    // Messages
    QVariantList m_messages;
    QHash<QString, ChatMessage> m_messageMap;
    QString m_activeChannel;
    QHash<QString, int> m_unreadCounts;

    // Typing indicators (Feature 8)
    QHash<QString, TypingIndicator> m_typingMap;
    QVariantList m_typingUsers;
    QTimer *m_typingTimer;

    // Feature 2: Message Queue with Priority
    // (pumped by m_messageQueueProcessTimer in the constructor)
    MessageQueueWorker *m_messageQueue;

    // Feature 3: Offline Message Storage
    // (flushed by m_offlineStorageTimer in the constructor)
    OfflineStorageWorker *m_offlineStorage;

    // Feature 1: Encryption
    EncryptionWorker *m_encryption;
    bool m_encryptionEnabled;
    QString m_encryptionStatusStr;
    QHash<QString, QByteArray> m_messageKeys; // messageId -> key

    // Feature 12: Search
    QString m_searchQuery;
    QVariantList m_searchResults;
    QTimer *m_searchTimer;

    // Feature 14: Presence
    PresenceStatus m_presenceStatus;
    QTimer *m_presenceTimer;
    QHash<QString, qint64> m_lastActivity;

    // Feature 11: Notifications
    bool m_notificationsEnabled;

    // Feature 7: Voice messages
    bool m_audioRecording;
    QString m_voiceMessagePath;
    QMediaRecorder *m_voiceRecorder;
    QAudioOutput *m_voicePlayer;
    QBuffer *m_voiceBuffer;

    // Feature 10: Reactions
    QHash<QString, QStringList> m_reactions; // messageId -> list of emoji

    // Feature 15: Forwarding
    QHash<QString, ChatMessage> m_forwardingMessages;

    // Feature 6: File sharing
    QHash<QString, QString> m_pendingFiles; // fileId -> filePath
    QDir m_downloadDirectory;

    // Theme
    bool m_darkTheme;
    QString m_userName;

    // WebSocket
    QWebSocketServer *m_webSocketServer;
    QList<QWebSocket *> m_clients;

    // Timers
    QTimer *m_messageQueueProcessTimer;
    QTimer *m_offlineStorageTimer;
    QTimer *m_encryptionTimer;

    // Mutex
    mutable QMutex m_mutex;
};

#endif // XAKCHAT_SERVICE_H
