// ============================================================================
// EcoKnowledgeService.h
// VoltraOS Eco-Friendly AI Knowledge Base Service
// Wikipedia-like knowledge base where users submit links for AI training.
// ============================================================================
// Manages community articles, link validation, voting, moderation,
// citation tracking, and the AI training pipeline.
// ============================================================================

#ifndef ECO_KNOWLEDGE_SERVICE_H
#define ECO_KNOWLEDGE_SERVICE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QVariantList>
#include <QDateTime>
#include <QHash>
#include <QMap>
#include <QList>
#include <QVector>
#include <QUrl>

// ============================================================================
// Article Structure
// ============================================================================

struct EcoArticle {
    QString id;
    QString title;
    QString content;
    QString summary;
    QStringList categories;
    QStringList citations;          // List of source URLs/DOIs
    QString author;
    QStringList contributors;
    int upvotes;
    int downvotes;
    double qualityScore;
    int version;
    QStringList editHistory;        // JSON strings of edit records
    QDateTime createdAt;
    QDateTime lastModified;
    bool isVerified;
    bool isModerated;
    bool isReadOnly;
    QVariantMap metadata;

    EcoArticle() : upvotes(0), downvotes(0), qualityScore(0.0),
                   version(1), isVerified(false), isModerated(false),
                   isReadOnly(false) {}
};

struct EcoLinkSubmission {
    QString id;
    QString url;
    QString description;
    QString category;
    QString submittedBy;
    QDateTime submittedAt;
    int upvotes;
    int downvotes;
    int verificationStatus;  // 0=pending, 1=verified, 2=rejected
    QString verificationNotes;
    QStringList detectedTopics;
    bool isApproved;

    EcoLinkSubmission() : upvotes(0), downvotes(0), verificationStatus(0), isApproved(false) {}
};

struct EcoContributor {
    QString userId;
    QString username;
    QString displayName;
    QString avatarUrl;
    QString bio;
    int articlesContributed;
    int linksSubmitted;
    int votesCast;
    double reputationScore;
    QStringList badges;
    QDateTime joinedAt;
    bool isTrusted;

    EcoContributor() : articlesContributed(0), linksSubmitted(0),
                       votesCast(0), reputationScore(0.0), isTrusted(false) {}
};

struct EcoCitation {
    QString id;
    QString sourceUrl;
    QString title;
    QString publisher;
    QDateTime publishedDate;
    QString doi;
    int citationCount;
    double credibilityScore;
    bool isVerified;

    EcoCitation() : citationCount(0), credibilityScore(0.0), isVerified(false) {}
};

struct EcoSearchResult {
    QString articleId;
    QString title;
    QString snippet;
    QStringList categories;
    double relevanceScore;
    QString author;
};

struct EcoLearningSession {
    QString sessionId;
    QString topic;
    QStringList sources;
    int articlesProcessed;
    double knowledgeGain;
    QDateTime startedAt;
    QDateTime completedAt;
    bool completed;
    QString modelVersion;
    double accuracyScore;

    EcoLearningSession() : articlesProcessed(0), knowledgeGain(0.0),
                           completed(false), accuracyScore(0.0) {}
};

// ============================================================================
// EcoKnowledgeService Class
// ============================================================================

class EcoKnowledgeService : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantList knowledgeBase READ knowledgeBase NOTIFY knowledgeBaseChanged)
    Q_PROPERTY(QVariantList userSubmittedLinks READ userSubmittedLinks NOTIFY linksChanged)
    Q_PROPERTY(QVariantList communityContributors READ communityContributors NOTIFY contributorsChanged)
    Q_PROPERTY(int learningSessions READ learningSessions NOTIFY learningSessionsChanged)

public:
    explicit EcoKnowledgeService(QObject *parent = nullptr);
    ~EcoKnowledgeService();

    // === Article Management ===
    Q_INVOKABLE QString addArticle(const QString &title, const QString &content,
                                    const QStringList &categories, const QString &author);
    Q_INVOKABLE QVariantMap getArticle(const QString &articleId) const;
    Q_INVOKABLE QVariantList getAllArticles() const;
    Q_INVOKABLE bool updateArticle(const QString &articleId, const QString &content, const QString &editor);
    Q_INVOKABLE bool deleteArticle(const QString &articleId, const QString &requester);
    Q_INVOKABLE void addCitationToArticle(const QString &articleId, const EcoCitation &citation);
    Q_INVOKABLE void addEditHistory(const QString &articleId, const QString &editRecord);

    // === Link Submission & Validation ===
    Q_INVOKABLE QString submitLink(const QString &url, const QString &description,
                                    const QString &category, const QString &submittedBy);
    Q_INVOKABLE bool validateLink(const QString &url, QString &validationError);
    Q_INVOKABLE void verifyLink(const QString &linkId, bool approved, const QString &notes);
    Q_INVOKABLE QVariantList getPendingLinks() const;
    Q_INVOKABLE QVariantList getVerifiedLinks() const;

    // === Community Voting ===
    Q_INVOKABLE bool voteOnArticle(const QString &articleId, bool isUpvote, const QString &userId);
    Q_INVOKABLE bool voteOnLink(const QString &linkId, bool isUpvote, const QString &userId);
    Q_INVOKABLE int getArticleScore(const QString &articleId) const;

    // === Search & Retrieval ===
    Q_INVOKABLE QVariantList searchArticles(const QString &query, int maxResults = 20);
    Q_INVOKABLE QVariantList searchByCategory(const QString &category);
    Q_INVOKABLE void rebuildSearchIndex();

    // === Moderation ===
    Q_INVOKABLE QVariantList getModerationQueue() const;
    Q_INVOKABLE void moderateArticle(const QString &articleId, bool approve, const QString &reason);
    Q_INVOKABLE void moderateLink(const QString &linkId, bool approve, const QString &reason);
    Q_INVOKABLE void toggleReadOnlyMode();

    // === AI Training Pipeline ===
    Q_INVOKABLE void startTrainingSession(const QString &topic);
    Q_INVOKABLE void processArticleForTraining(const QString &articleId);
    Q_INVOKABLE void extractKnowledgeFromArticle(const QString &articleId, QVariantMap &extracted);
    Q_INVOKABLE void completeTrainingSession();
    Q_INVOKABLE void trainModelOnKnowledgeBase();

    // === Citation Manager ===
    Q_INVOKABLE QString addCitation(const QString &sourceUrl, const QString &title, const QString &publisher);
    Q_INVOKABLE QVariantMap getCitationDetails(const QString &citationId) const;
    Q_INVOKABLE double computeCredibilityScore(const QString &citationId);
    Q_INVOKABLE void reindexCitations();

    // === Contribution Tracking ===
    Q_INVOKABLE QString registerContributor(const QString &userId, const QString &username, const QString &displayName);
    Q_INVOKABLE void recordContribution(const QString &userId, const QString &type, const QString &targetId);
    Q_INVOKABLE QVariantList getTopContributors(int limit = 10);
    Q_INVOKABLE QVariantList getContributorBadges(const QString &userId);
    Q_INVOKABLE void awardBadge(const QString &userId, const QString &badgeName);

    // === Quality Scoring ===
    Q_INVOKABLE double computeArticleQuality(const QString &articleId);
    Q_INVOKABLE double computeContentQualityScore();
    Q_INVOKABLE void recalculateAllQualityScores();

    // === Version Control ===
    Q_INVOKABLE QVariantList getArticleVersions(const QString &articleId);
    Q_INVOKABLE bool restoreArticleVersion(const QString &articleId, int version);
    Q_INVOKABLE int getCurrentVersion(const QString &articleId);

    // === Discussion / Comments ===
    Q_INVOKABLE QString addComment(const QString &articleId, const QString &comment, const QString &author);
    Q_INVOKABLE QVariantList getComments(const QString &articleId);

    // === Getters ===
    QVariantList knowledgeBase() const;
    QVariantList userSubmittedLinks() const;
    QVariantList communityContributors() const;
    int learningSessions() const { return m_learningSessions; }
    QString lastLearnedTopic() const { return m_lastLearnedTopic; }
    QStringList articleCategories() const { return m_articleCategories; }
    QString aiTrainingStatus() const { return m_aiTrainingStatus; }
    int communityVersion() const { return m_communityVersion; }
    bool readOnlyMode() const { return m_readOnlyMode; }
    QVariantList moderationQueue() const;
    double contentQualityScore() const { return m_contentQualityScore; }
    int totalCitations() const { return m_citations.count(); }

signals:
    void knowledgeBaseChanged();
    void linksChanged();
    void contributorsChanged();
    void learningSessionsChanged();
    void topicChanged();
    void categoriesChanged();
    void trainingStatusChanged();
    void versionChanged();
    void readOnlyModeChanged();
    void moderationQueueChanged();
    void qualityScoreChanged();
    void citationsChanged();
    void articleAdded(const QString &articleId);
    void linkSubmitted(const QString &linkId);
    void articleModerated(const QString &articleId, bool approved);
    void trainingCompleted(const QString &topic);
    void citationAdded(const QString &citationId);
    void contributorRegistered(const QString &userId);

private:
    void initializeCategories();
    void initializeDefaultArticles();
    void generateArticleId();
    void generateLinkId();
    void generateContributorId();
    void generateCitationId();
    void generateSessionId();
    QString computeArticleSummary(const QString &content);
    QStringList extractKeywords(const QString &text);
    void updateSearchIndex(const EcoArticle &article);
    void removeFromSearchIndex(const EcoArticle &article);
    double calculateTFIDFScore(const QString &query, const EcoArticle &article);
    EcoCitation parseUrlToCitation(const QString &url);

    // Data stores
    QList<EcoArticle> m_knowledgeBase;
    QList<EcoLinkSubmission> m_userSubmittedLinks;
    QList<EcoContributor> m_communityContributors;
    QList<EcoCitation> m_citations;
    QList<EcoLearningSession> m_learningSessionsHistory;
    QHash<QString, EcoArticle> m_searchIndex;          // keyword -> article
    QMap<QString, QVariantList> m_articleVersions;      // articleId -> versions
    QMap<QString, QVariantList> m_articleComments;      // articleId -> comments
    QMap<QString, int> m_articleVoteCounts;              // articleId -> net votes
    QMap<QString, int> m_linkVoteCounts;                 // linkId -> net votes
    QSet<QString> m_votedUsersOnArticles;
    QSet<QString> m_votedUsersOnLinks;

    // Counters & state
    int m_learningSessions;
    QString m_lastLearnedTopic;
    QStringList m_articleCategories;
    QString m_aiTrainingStatus;
    int m_communityVersion;
    bool m_readOnlyMode;
    double m_contentQualityScore;
    int m_pendingModerationItems;

    // ID counters
    int m_nextArticleNum;
    int m_nextLinkNum;
    int m_nextContributorNum;
    int m_nextCitationNum;
    int m_nextSessionNum;
};

#endif // ECO_KNOWLEDGE_SERVICE_H
