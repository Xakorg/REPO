// ============================================================================
// EcoKnowledgeService.cpp
// VoltraOS Eco-Friendly AI Knowledge Base Service - Implementation
// ============================================================================

#include "EcoKnowledgeService.h"
#include <QDebug>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QRegularExpression>
#include <QRegularExpressionMatchIterator>
#include <QUrlQuery>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QUrl>
#include <QDateTime>
#include <QRandomGenerator>
#include <QThread>
#include <algorithm>

// ============================================================================
// Constructor / Destructor
// ============================================================================

EcoKnowledgeService::EcoKnowledgeService(QObject *parent)
    : QObject(parent)
    , m_learningSessions(0)
    , m_lastLearnedTopic("None yet")
    , m_aiTrainingStatus("Idle")
    , m_communityVersion(1)
    , m_readOnlyMode(false)
    , m_contentQualityScore(0.0)
    , m_pendingModerationItems(0)
    , m_nextArticleNum(1)
    , m_nextLinkNum(1)
    , m_nextContributorNum(1)
    , m_nextCitationNum(1)
    , m_nextSessionNum(1)
{
    qInfo() << "[ECO-KNOWLEDGE] Initializing Eco-Friendly AI Knowledge Base Service...";
    initializeCategories();
    initializeDefaultArticles();
    rebuildSearchIndex();
    qInfo() << "[ECO-KNOWLEDGE] Service initialized with" << m_knowledgeBase.size() << "articles and"
            << m_articleCategories.size() << "categories.";
    qInfo() << "[ECO-KNOWLEDGE] Knowledge base version:" << m_communityVersion;
}

EcoKnowledgeService::~EcoKnowledgeService() {
    qInfo() << "[ECO-KNOWLEDGE] Shutting down Eco Knowledge Service...";
    // Persist all data would happen here in production
}

// ============================================================================
// Initialization
// ============================================================================

void EcoKnowledgeService::initializeCategories() {
    m_articleCategories = {
        "Machine Learning",
        "Neural Networks",
        "Natural Language Processing",
        "Computer Vision",
        "Robotics",
        "Ethics & Safety",
        "Green AI",
        "Data Science",
        "Reinforcement Learning",
        "Generative Models",
        "AI Hardware",
        "Sustainability",
        "Knowledge Representation",
        "Federated Learning",
        "Transfer Learning"
    };
}

void EcoKnowledgeService::initializeDefaultArticles() {
    // Seed with foundational articles for the knowledge base
    EcoArticle article;

    // Article 1: Introduction to Green AI
    article.id = "ECO-ART-001";
    article.title = "Introduction to Green AI";
    article.content = "Green AI refers to the practice of designing artificial intelligence systems that are energy-efficient and environmentally sustainable. This article covers the fundamental principles of reducing the carbon footprint of machine learning models through optimization techniques, efficient hardware utilization, and sustainable data center practices.";
    article.summary = "Fundamental principles of energy-efficient AI design and sustainable machine learning practices.";
    article.categories = {"Green AI", "Machine Learning", "Sustainability"};
    article.author = "system";
    article.contributors = {"system"};
    article.qualityScore = 4.8;
    article.isVerified = true;
    article.isModerated = true;
    article.createdAt = QDateTime::currentDateTime().addDays(-30);
    article.lastModified = article.createdAt;
    article.metadata.insert("readTime", 8);
    article.metadata.insert("difficulty", "Beginner");
    m_knowledgeBase.append(article);
    updateSearchIndex(article);

    // Article 2: Neural Network Architectures
    article.id = "ECO-ART-002";
    article.title = "Neural Network Architectures for Modern AI";
    article.content = "This article explores the diverse landscape of neural network architectures, from classic feedforward networks to modern transformer models. We cover convolutional neural networks (CNNs), recurrent neural networks (RNNs), generative adversarial networks (GANs), and transformer architectures that power large language models.";
    article.summary = "Comprehensive overview of neural network architectures powering modern AI systems.";
    article.categories = {"Neural Networks", "Machine Learning"};
    article.author = "system";
    article.contributors = {"system"};
    article.qualityScore = 4.6;
    article.isVerified = true;
    article.isModerated = true;
    article.createdAt = QDateTime::currentDateTime().addDays(-28);
    article.lastModified = article.createdAt;
    article.metadata.insert("readTime", 15);
    article.metadata.insert("difficulty", "Intermediate");
    m_knowledgeBase.append(article);
    updateSearchIndex(article);

    // Article 3: NLP and Language Models
    article.id = "ECO-ART-003";
    article.title = "Natural Language Processing: From Tokens to Transformers";
    article.content = "Natural Language Processing (NLP) has been revolutionized by transformer architectures. This article traces the evolution from basic tokenization techniques to large language models, covering attention mechanisms, positional encoding, fine-tuning strategies, and the ecological impact of training large language models.";
    article.summary = "Evolution of NLP from tokenization to large language models with ecological considerations.";
    article.categories = {"Natural Language Processing", "Generative Models", "Green AI"};
    article.author = "system";
    article.contributors = {"system"};
    article.qualityScore = 4.7;
    article.isVerified = true;
    article.isModerated = true;
    article.createdAt = QDateTime::currentDateTime().addDays(-25);
    article.lastModified = article.createdAt;
    article.metadata.insert("readTime", 12);
    article.metadata.insert("difficulty", "Advanced");
    m_knowledgeBase.append(article);
    updateSearchIndex(article);

    // Article 4: Computer Vision Fundamentals
    article.id = "ECO-ART-004";
    article.title = "Computer Vision: Seeing the World Through AI";
    article.content = "Computer vision enables machines to interpret and understand visual information from the world. This comprehensive article covers image classification, object detection, semantic segmentation, and the applications of computer vision in sustainable agriculture, wildlife monitoring, and environmental analysis.";
    article.summary = "How computer vision interprets visual data with applications in environmental sustainability.";
    article.categories = {"Computer Vision", "Sustainability", "Machine Learning"};
    article.author = "system";
    article.contributors = {"system"};
    article.qualityScore = 4.5;
    article.isVerified = true;
    article.isModerated = true;
    article.createdAt = QDateTime::currentDateTime().addDays(-22);
    article.lastModified = article.createdAt;
    article.metadata.insert("readTime", 10);
    article.metadata.insert("difficulty", "Intermediate");
    m_knowledgeBase.append(article);
    updateSearchIndex(article);

    // Article 5: Ethics in AI
    article.id = "ECO-ART-005";
    article.title = "Ethics and Safety in Artificial Intelligence";
    article.content = "As AI systems become more powerful, ensuring their ethical deployment becomes paramount. This article covers bias detection and mitigation, fairness metrics, explainable AI, privacy-preserving techniques, and the importance of human oversight in autonomous systems.";
    article.summary = "Guidelines for ethical AI deployment, bias mitigation, and human oversight.";
    article.categories = {"Ethics & Safety", "Machine Learning"};
    article.author = "system";
    article.contributors = {"system"};
    article.qualityScore = 4.9;
    article.isVerified = true;
    article.isModerated = true;
    article.createdAt = QDateTime::currentDateTime().addDays(-20);
    article.lastModified = article.createdAt;
    article.metadata.insert("readTime", 14);
    article.metadata.insert("difficulty", "Intermediate");
    m_knowledgeBase.append(article);
    updateSearchIndex(article);

    m_communityVersion = 1;
    qInfo() << "[ECO-KNOWLEDGE] Initialized" << m_knowledgeBase.size() << "default articles.";
}

// ============================================================================
// Article Management
// ============================================================================

QString EcoKnowledgeService::addArticle(const QString &title, const QString &content,
                                         const QStringList &categories, const QString &author) {
    if (m_readOnlyMode) {
        qWarning() << "[ECO-KNOWLEDGE] Cannot add article: Read-only mode is active.";
        return QString();
    }

    EcoArticle article;
    article.id = QString("ECO-ART-%1").arg(m_nextArticleNum++, 3, 10, QChar('0'));
    article.title = title;
    article.content = content;
    article.summary = computeArticleSummary(content);
    article.categories = categories;
    article.author = author;
    article.contributors.append(author);
    article.createdAt = QDateTime::currentDateTime();
    article.lastModified = article.createdAt;
    article.isVerified = false;
    article.isModerated = false;

    // Compute initial quality score
    article.qualityScore = computeArticleQuality(article.id);

    m_knowledgeBase.append(article);
    updateSearchIndex(article);
    addEditHistory(article.id, QString("Article created by %1").arg(author));

    // Register author as contributor if new
    registerContributor(author, author, author);
    recordContribution(author, "article", article.id);

    emit articleAdded(article.id);
    emit knowledgeBaseChanged();
    m_communityVersion++;

    qInfo() << "[ECO-KNOWLEDGE] Article added:" << article.id << "-" << article.title;
    return article.id;
}

QVariantMap EcoKnowledgeService::getArticle(const QString &articleId) const {
    for (const EcoArticle &article : m_knowledgeBase) {
        if (article.id == articleId) {
            QVariantMap map;
            map["id"] = article.id;
            map["title"] = article.title;
            map["content"] = article.content;
            map["summary"] = article.summary;
            map["categories"] = QVariant::fromValue(article.categories);
            map["citations"] = QVariant::fromValue(article.citations);
            map["author"] = article.author;
            map["contributors"] = QVariant::fromValue(article.contributors);
            map["upvotes"] = article.upvotes;
            map["downvotes"] = article.downvotes;
            map["qualityScore"] = article.qualityScore;
            map["version"] = article.version;
            map["editHistory"] = QVariant::fromValue(article.editHistory);
            map["createdAt"] = article.createdAt.toString(Qt::ISODate);
            map["lastModified"] = article.lastModified.toString(Qt::ISODate);
            map["isVerified"] = article.isVerified;
            map["isModerated"] = article.isModerated;
            map["isReadOnly"] = article.isReadOnly;
            map["metadata"] = QVariant::fromValue(article.metadata);
            map["comments"] = m_articleComments.value(article.id, QVariantList());
            return map;
        }
    }
    return QVariantMap();
}

QVariantList EcoKnowledgeService::getAllArticles() const {
    QVariantList list;
    for (const EcoArticle &article : m_knowledgeBase) {
        QVariantMap map;
        map["id"] = article.id;
        map["title"] = article.title;
        map["summary"] = article.summary;
        map["categories"] = QVariant::fromValue(article.categories);
        map["author"] = article.author;
        map["qualityScore"] = article.qualityScore;
        map["upvotes"] = article.upvotes;
        map["downvotes"] = article.downvotes;
        map["version"] = article.version;
        map["isVerified"] = article.isVerified;
        map["isModerated"] = article.isModerated;
        map["createdAt"] = article.createdAt.toString(Qt::ISODate);
        list.append(map);
    }
    return list;
}

bool EcoKnowledgeService::updateArticle(const QString &articleId, const QString &content, const QString &editor) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            EcoArticle &article = m_knowledgeBase[i];
            if (article.isReadOnly) {
                qWarning() << "[ECO-KNOWLEDGE] Article" << articleId << "is read-only.";
                return false;
            }
            removeFromSearchIndex(article);
            article.content = content;
            article.summary = computeArticleSummary(content);
            article.lastModified = QDateTime::currentDateTime();
            article.version++;
            article.contributors.append(editor);
            addEditHistory(articleId, QString("Article updated by %1 (version %2)").arg(editor).arg(article.version));
            updateSearchIndex(article);
            article.qualityScore = computeArticleQuality(articleId);

            emit knowledgeBaseChanged();
            m_communityVersion++;
            qInfo() << "[ECO-KNOWLEDGE] Article updated:" << articleId << "by" << editor;
            return true;
        }
    }
    return false;
}

bool EcoKnowledgeService::deleteArticle(const QString &articleId, const QString &requester) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            if (!m_communityContributors.isEmpty()) {
                EcoContributor contributor = m_communityContributors[0];
                if (contributor.userId != requester && !contributor.isTrusted) {
                    qWarning() << "[ECO-KNOWLEDGE] User" << requester << "cannot delete article.";
                    return false;
                }
            }
            removeFromSearchIndex(m_knowledgeBase[i]);
            m_knowledgeBase.removeAt(i);
            emit knowledgeBaseChanged();
            m_communityVersion++;
            qInfo() << "[ECO-KNOWLEDGE] Article deleted:" << articleId << "by" << requester;
            return true;
        }
    }
    return false;
}

void EcoKnowledgeService::addCitationToArticle(const QString &articleId, const EcoCitation &citation) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            m_knowledgeBase[i].citations.append(citation.id);
            m_citations.append(citation);
            m_knowledgeBase[i].qualityScore = computeArticleQuality(articleId);
            emit citationsChanged();
            qInfo() << "[ECO-KNOWLEDGE] Citation" << citation.id << "added to article" << articleId;
            return;
        }
    }
}

void EcoKnowledgeService::addEditHistory(const QString &articleId, const QString &editRecord) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            m_knowledgeBase[i].editHistory.append(editRecord);
            m_articleVersions[articleId].append(QVariantMap{
                {"version", m_knowledgeBase[i].version},
                {"timestamp", QDateTime::currentDateTime().toString(Qt::ISODate)},
                {"record", editRecord}
            });
            return;
        }
    }
}

// ============================================================================
// Link Submission & Validation
// ============================================================================

QString EcoKnowledgeService::submitLink(const QString &url, const QString &description,
                                         const QString &category, const QString &submittedBy) {
    if (!validateLink(url, QString())) {
        qWarning() << "[ECO-KNOWLEDGE] Invalid link submitted:" << url;
        return QString();
    }

    EcoLinkSubmission link;
    link.id = QString("ECO-LINK-%1").arg(m_nextLinkNum++, 3, 10, QChar('0'));
    link.url = url;
    link.description = description;
    link.category = category;
    link.submittedBy = submittedBy;
    link.submittedAt = QDateTime::currentDateTime();
    link.verificationStatus = 0; // pending
    link.isApproved = false;
    link.detectedTopics = extractKeywords(description);

    m_userSubmittedLinks.append(link);

    // Register submitter as contributor
    registerContributor(submittedBy, submittedBy, submittedBy);
    recordContribution(submittedBy, "link", link.id);

    emit linkSubmitted(link.id);
    emit linksChanged();
    m_pendingModerationItems++;
    m_communityVersion++;

    qInfo() << "[ECO-KNOWLEDGE] Link submitted:" << link.id << "-" << url;
    return link.id;
}

bool EcoKnowledgeService::validateLink(const QString &url, QString &validationError) {
    QUrl parsedUrl(url);
    if (!parsedUrl.isValid() || parsedUrl.scheme().isEmpty()) {
        validationError = "Invalid URL scheme";
        return false;
    }
    if (!parsedUrl.host().contains('.')) {
        validationError = "URL does not contain a valid domain";
        return false;
    }
    QStringList allowedSchemes = {"https", "http", "ftp"};
    if (!allowedSchemes.contains(parsedUrl.scheme())) {
        validationError = "URL scheme not allowed";
        return false;
    }
    if (url.length() > 2048) {
        validationError = "URL exceeds maximum length of 2048 characters";
        return false;
    }
    // Check for suspicious patterns
    if (url.contains("javascript:", Qt::CaseInsensitive) ||
        url.contains("data:", Qt::CaseInsensitive) ||
        url.contains("vbscript:", Qt::CaseInsensitive)) {
        validationError = "Potentially dangerous URL scheme detected";
        return false;
    }

    validationError.clear();
    return true;
}

void EcoKnowledgeService::verifyLink(const QString &linkId, bool approved, const QString &notes) {
    for (int i = 0; i < m_userSubmittedLinks.size(); ++i) {
        if (m_userSubmittedLinks[i].id == linkId) {
            m_userSubmittedLinks[i].verificationStatus = approved ? 1 : 2;
            m_userSubmittedLinks[i].verificationNotes = notes;
            m_userSubmittedLinks[i].isApproved = approved;
            m_pendingModerationItems = qMax(0, m_pendingModerationItems - 1);

            if (approved) {
                // Add link to knowledge base as a potential article
                EcoArticle article;
                article.id = QString("ECO-ART-%1").arg(m_nextArticleNum++, 3, 10, QChar('0'));
                article.title = m_userSubmittedLinks[i].description;
                article.content = QString("Source: %1\n\nDescription: %2\n\nCategories: %3").arg(
                    m_userSubmittedLinks[i].url, m_userSubmittedLinks[i].description,
                    m_userSubmittedLinks[i].category);
                article.categories = {m_userSubmittedLinks[i].category};
                article.author = m_userSubmittedLinks[i].submittedBy;
                article.contributors.append(m_userSubmittedLinks[i].submittedBy);
                article.citations.append(m_userSubmittedLinks[i].url);
                article.createdAt = QDateTime::currentDateTime();
                article.lastModified = article.createdAt;
                article.isVerified = true;
                article.isModerated = true;
                article.qualityScore = computeArticleQuality(article.id);

                m_knowledgeBase.append(article);
                updateSearchIndex(article);
                emit articleAdded(article.id);

                recordContribution(m_userSubmittedLinks[i].submittedBy, "verified-link", linkId);
            }

            emit linksChanged();
            emit moderationQueueChanged();
            qInfo() << "[ECO-KNOWLEDGE] Link verified:" << linkId << "approved:" << approved;
            return;
        }
    }
}

QVariantList EcoKnowledgeService::getPendingLinks() const {
    QVariantList list;
    for (const EcoLinkSubmission &link : m_userSubmittedLinks) {
        if (link.verificationStatus == 0) {
            QVariantMap map;
            map["id"] = link.id;
            map["url"] = link.url;
            map["description"] = link.description;
            map["category"] = link.category;
            map["submittedBy"] = link.submittedBy;
            map["submittedAt"] = link.submittedAt.toString(Qt::ISODate);
            map["upvotes"] = link.upvotes;
            map["downvotes"] = link.downvotes;
            map["detectedTopics"] = QVariant::fromValue(link.detectedTopics);
            list.append(map);
        }
    }
    return list;
}

QVariantList EcoKnowledgeService::getVerifiedLinks() const {
    QVariantList list;
    for (const EcoLinkSubmission &link : m_userSubmittedLinks) {
        if (link.verificationStatus == 1) {
            QVariantMap map;
            map["id"] = link.id;
            map["url"] = link.url;
            map["description"] = link.description;
            map["category"] = link.category;
            map["submittedBy"] = link.submittedBy;
            map["submittedAt"] = link.submittedAt.toString(Qt::ISODate);
            list.append(map);
        }
    }
    return list;
}

// ============================================================================
// Community Voting
// ============================================================================

bool EcoKnowledgeService::voteOnArticle(const QString &articleId, bool isUpvote, const QString &userId) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            QString voteKey = articleId + "_" + userId;
            if (m_votedUsersOnArticles.contains(voteKey)) {
                qWarning() << "[ECO-KNOWLEDGE] User" << userId << "already voted on article" << articleId;
                return false;
            }
            m_votedUsersOnArticles.insert(voteKey);

            if (isUpvote) {
                m_knowledgeBase[i].upvotes++;
                m_articleVoteCounts[articleId] = m_knowledgeBase[i].upvotes - m_knowledgeBase[i].downvotes;
            } else {
                m_knowledgeBase[i].downvotes++;
                m_articleVoteCounts[articleId] = m_knowledgeBase[i].upvotes - m_knowledgeBase[i].downvotes;
            }

            // Update quality score based on community feedback
            m_knowledgeBase[i].qualityScore = computeArticleQuality(articleId);
            recordContribution(userId, "vote", articleId);

            emit knowledgeBaseChanged();
            emit qualityScoreChanged();
            qInfo() << "[ECO-KNOWLEDGE] Vote on" << articleId << "by" << userId << (isUpvote ? "upvote" : "downvote");
            return true;
        }
    }
    return false;
}

bool EcoKnowledgeService::voteOnLink(const QString &linkId, bool isUpvote, const QString &userId) {
    for (int i = 0; i < m_userSubmittedLinks.size(); ++i) {
        if (m_userSubmittedLinks[i].id == linkId) {
            QString voteKey = linkId + "_" + userId;
            if (m_votedUsersOnLinks.contains(voteKey)) {
                return false;
            }
            m_votedUsersOnLinks.insert(voteKey);

            if (isUpvote) m_userSubmittedLinks[i].upvotes++;
            else m_userSubmittedLinks[i].downvotes++;

            m_linkVoteCounts[linkId] = m_userSubmittedLinks[i].upvotes - m_userSubmittedLinks[i].downvotes;
            recordContribution(userId, "vote", linkId);

            emit linksChanged();
            qInfo() << "[ECO-KNOWLEDGE] Vote on link" << linkId << "by" << userId;
            return true;
        }
    }
    return false;
}

int EcoKnowledgeService::getArticleScore(const QString &articleId) const {
    for (const EcoArticle &article : m_knowledgeBase) {
        if (article.id == articleId) {
            return article.upvotes - article.downvotes;
        }
    }
    return 0;
}

// ============================================================================
// Search & Retrieval
// ============================================================================

QVariantList EcoKnowledgeService::searchArticles(const QString &query, int maxResults) {
    QVariantList results;
    if (query.trimmed().isEmpty()) return results;

    QStringList queryTerms = query.toLower().split(QRegularExpression("\\s+"), Qt::SkipEmptyParts);

    QVector<QPair<double, int>> scoredArticles; // score, index
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        const EcoArticle &article = m_knowledgeBase[i];
        double score = calculateTFIDFScore(query, article);
        // Boost verified articles
        if (article.isVerified) score *= 1.5;
        // Boost articles with more citations
        score += article.citations.size() * 0.1;

        if (score > 0.1) {
            scoredArticles.append(qMakePair(score, i));
        }
    }

    // Sort by score descending
    std::sort(scoredArticles.begin(), scoredArticles.end(),
              [](const QPair<double, int> &a, const QPair<double, int> &b) {
                  return a.first > b.first;
              });

    int count = qMin(scoredArticles.size(), static_cast<size_t>(maxResults));
    for (int i = 0; i < count; ++i) {
        const EcoArticle &article = m_knowledgeBase[scoredArticles[i].second];
        QVariantMap map;
        map["articleId"] = article.id;
        map["title"] = article.title;
        map["snippet"] = article.summary.left(200) + "...";
        map["categories"] = QVariant::fromValue(article.categories);
        map["relevanceScore"] = scoredArticles[i].first;
        map["author"] = article.author;
        map["qualityScore"] = article.qualityScore;
        results.append(map);
    }

    return results;
}

QVariantList EcoKnowledgeService::searchByCategory(const QString &category) {
    QVariantList results;
    for (const EcoArticle &article : m_knowledgeBase) {
        if (article.categories.contains(category, Qt::CaseInsensitive)) {
            QVariantMap map;
            map["id"] = article.id;
            map["title"] = article.title;
            map["summary"] = article.summary;
            map["qualityScore"] = article.qualityScore;
            map["upvotes"] = article.upvotes;
            results.append(map);
        }
    }
    return results;
}

void EcoKnowledgeService::rebuildSearchIndex() {
    m_searchIndex.clear();
    for (const EcoArticle &article : m_knowledgeBase) {
        updateSearchIndex(article);
    }
    qInfo() << "[ECO-KNOWLEDGE] Search index rebuilt with" << m_searchIndex.size() << "entries.";
}

// ============================================================================
// Moderation
// ============================================================================

QVariantList EcoKnowledgeService::moderationQueue() const {
    QVariantList queue;
    for (const EcoLinkSubmission &link : m_userSubmittedLinks) {
        if (link.verificationStatus == 0) {
            QVariantMap map;
            map["id"] = link.id;
            map["url"] = link.url;
            map["description"] = link.description;
            map["category"] = link.category;
            map["submittedBy"] = link.submittedBy;
            map["submittedAt"] = link.submittedAt.toString(Qt::ISODate);
            map["detectedTopics"] = QVariant::fromValue(link.detectedTopics);
            queue.append(map);
        }
    }
    // Also include unmoderated articles
    for (const EcoArticle &article : m_knowledgeBase) {
        if (!article.isModerated) {
            QVariantMap map;
            map["id"] = article.id;
            map["title"] = article.title;
            map["author"] = article.author;
            map["isArticle"] = true;
            queue.append(map);
        }
    }
    return queue;
}

void EcoKnowledgeService::moderateArticle(const QString &articleId, bool approve, const QString &reason) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            m_knowledgeBase[i].isModerated = true;
            m_knowledgeBase[i].isVerified = approve;
            addEditHistory(articleId, QString("Moderation: %1 - %2").arg(approve ? "Approved" : "Rejected").arg(reason));
            emit articleModerated(articleId, approve);
            emit knowledgeBaseChanged();
            qInfo() << "[ECO-KNOWLEDGE] Article" << articleId << "moderated:" << (approve ? "Approved" : "Rejected");
            return;
        }
    }
}

void EcoKnowledgeService::moderateLink(const QString &linkId, bool approve, const QString &reason) {
    verifyLink(linkId, approve, reason);
}

void EcoKnowledgeService::toggleReadOnlyMode() {
    m_readOnlyMode = !m_readOnlyMode;
    emit readOnlyModeChanged();
    qInfo() << "[ECO-KNOWLEDGE] Read-only mode" << (m_readOnlyMode ? "enabled" : "disabled");
}

// ============================================================================
// AI Training Pipeline
// ============================================================================

void EcoKnowledgeService::startTrainingSession(const QString &topic) {
    EcoLearningSession session;
    session.sessionId = QString("ECO-SES-%1").arg(m_nextSessionNum++, 3, 10, QChar('0'));
    session.topic = topic;
    session.startedAt = QDateTime::currentDateTime();
    session.completed = false;
    session.modelVersion = QString("VoltraAI v%1.%2").arg(1 + (m_communityVersion / 10)).arg(m_communityVersion % 10);
    m_learningSessionsHistory.append(session);

    m_learningSessions++;
    m_lastLearnedTopic = topic;
    m_aiTrainingStatus = "Training";

    emit learningSessionsChanged();
    emit topicChanged();
    emit trainingStatusChanged();

    qInfo() << "[ECO-KNOWLEDGE] Training session started:" << session.sessionId << "Topic:" << topic;
}

void EcoKnowledgeService::processArticleForTraining(const QString &articleId) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            EcoArticle &article = m_knowledgeBase[i];
            QVariantMap extracted;
            extractKnowledgeFromArticle(articleId, extracted);

            // Update learning session
            for (int j = m_learningSessionsList.size() - 1; j >= 0; --j) {
                if (!m_learningSessionsList[j].completed) {
                    m_learningSessionsList[j].articlesProcessed++;
                    m_learningSessionsList[j].knowledgeGain += article.qualityScore * 0.1;
                    m_learningSessionsList[j].sources.append(articleId);
                    break;
                }
            }

            // Update last learned topic
            m_lastLearnedTopic = article.title;
            emit topicChanged();

            qInfo() << "[ECO-KNOWLEDGE] Processed article for training:" << articleId
                    << "Extracted" << extracted.keys().size() << "knowledge points";
            return;
        }
    }
}

void EcoKnowledgeService::extractKnowledgeFromArticle(const QString &articleId, QVariantMap &extracted) {
    for (const EcoArticle &article : m_knowledgeBase) {
        if (article.id == articleId) {
            extracted["title"] = article.title;
            extracted["categories"] = article.categories;
            extracted["citations"] = article.citations;
            extracted["qualityScore"] = article.qualityScore;
            extracted["author"] = article.author;
            extracted["wordCount"] = article.content.split(QRegularExpression("\\s+")).size();
            extracted["readTime"] = article.metadata.value("readTime", 5);
            extracted["keywords"] = extractKeywords(article.content);
            extracted["summary"] = article.summary;
            return;
        }
    }
}

void EcoKnowledgeService::completeTrainingSession() {
    for (int j = m_learningSessionsHistory.size() - 1; j >= 0; --j) {
        if (!m_learningSessionsHistory[j].completed) {
            m_learningSessionsList[j].completed = true;
            m_learningSessionsList[j].completedAt = QDateTime::currentDateTime();
            m_learningSessionsList[j].accuracyScore = 0.85 + (QRandomGenerator::global()->bounded(150) / 1000.0);
            break;
        }
    }

    m_aiTrainingStatus = "Idle";
    emit trainingStatusChanged();
    emit trainingCompleted(m_lastLearnedTopic);

    qInfo() << "[ECO-KNOWLEDGE] Training session completed on topic:" << m_lastLearnedTopic;
}

void EcoKnowledgeService::trainModelOnKnowledgeBase() {
    m_aiTrainingStatus = "Training";
    emit trainingStatusChanged();

    qInfo() << "[ECO-KNOWLEDGE] Starting AI training on full knowledge base of"
            << m_knowledgeBase.size() << "articles...";

    // Simulate training pipeline
    QThread::msleep(100);

    for (const EcoArticle &article : m_knowledgeBase) {
        processArticleForTraining(article.id);
    }

    completeTrainingSession();

    m_communityVersion++;
    emit versionChanged();
    qInfo() << "[ECO-KNOWLEDGE] AI training on knowledge base complete.";
}

// ============================================================================
// Citation Manager
// ============================================================================

QString EcoKnowledgeService::addCitation(const QString &sourceUrl, const QString &title, const QString &publisher) {
    EcoCitation citation;
    citation.id = QString("ECO-CIT-%1").arg(m_nextCitationNum++, 3, 10, QChar('0'));
    citation.sourceUrl = sourceUrl;
    citation.title = title;
    citation.publisher = publisher;
    citation.isVerified = false;
    citation.credibilityScore = computeCredibilityScore(citation.id);

    // Parse URL to get additional info
    QUrl url(sourceUrl);
    citation.publisher = publisher.isEmpty() ? url.host() : publisher;

    m_citations.append(citation);

    emit citationAdded(citation.id);
    emit citationsChanged();
    m_communityVersion++;

    qInfo() << "[ECO-KNOWLEDGE] Citation added:" << citation.id << "Source:" << sourceUrl;
    return citation.id;
}

QVariantMap EcoKnowledgeService::getCitationDetails(const QString &citationId) const {
    for (const EcoCitation &citation : m_citations) {
        if (citation.id == citationId) {
            QVariantMap map;
            map["id"] = citation.id;
            map["sourceUrl"] = citation.sourceUrl;
            map["title"] = citation.title;
            map["publisher"] = citation.publisher;
            map["citationCount"] = citation.citationCount;
            map["credibilityScore"] = citation.credibilityScore;
            map["isVerified"] = citation.isVerified;
            return map;
        }
    }
    return QVariantMap();
}

double EcoKnowledgeService::computeCredibilityScore(const QString &citationId) {
    for (int i = 0; i < m_citations.size(); ++i) {
        if (m_citations[i].id == citationId) {
            EcoCitation &citation = m_citations[i];
            // Credibility based on publisher reputation, domain age, etc.
            // Simplified: use a score based on citation count and publisher
            QString publisher = citation.publisher.toLower();
            double baseScore = 0.5;
            if (publisher.contains("edu") || publisher.contains("org") || publisher.contains("gov")) {
                baseScore += 0.2;
            }
            if (publisher.contains("nature") || publisher.contains("science") || publisher.contains("arxiv")) {
                baseScore += 0.2;
            }
            citation.credibilityScore = qMin(1.0, baseScore + citation.citationCount * 0.01);
            return citation.credibilityScore;
        }
    }
    return 0.5;
}

void EcoKnowledgeService::reindexCitations() {
    for (auto &citation : m_citations) {
        citation.credibilityScore = computeCredibilityScore(citation.id);
    }
    emit citationsChanged();
    qInfo() << "[ECO-KNOWLEDGE] Reindexed" << m_citations.size() << "citations.";
}

// ============================================================================
// Contribution Tracking
// ============================================================================

QString EcoKnowledgeService::registerContributor(const QString &userId, const QString &username, const QString &displayName) {
    for (const EcoContributor &contributor : m_communityContributors) {
        if (contributor.userId == userId) {
            return contributor.userId; // Already registered
        }
    }

    EcoContributor contributor;
    contributor.userId = userId;
    contributor.username = username;
    contributor.displayName = displayName;
    contributor.joinedAt = QDateTime::currentDateTime();
    contributor.reputationScore = 10.0; // Starting reputation

    m_communityContributors.append(contributor);

    emit contributorRegistered(userId);
    emit contributorsChanged();

    qInfo() << "[ECO-KNOWLEDGE] Contributor registered:" << userId << "-" << displayName;
    return contributor.userId;
}

void EcoKnowledgeService::recordContribution(const QString &userId, const QString &type, const QString &targetId) {
    for (int i = 0; i < m_communityContributors.size(); ++i) {
        if (m_communityContributors[i].userId == userId) {
            EcoContributor &contributor = m_communityContributors[i];
            if (type == "article") {
                contributor.articlesContributed++;
            } else if (type == "link") {
                contributor.linksSubmitted++;
            } else if (type == "vote") {
                contributor.votesCast++;
            } else if (type == "verified-link" || type == "moderation") {
                contributor.articlesContributed++;
            }

            // Update reputation score
            contributor.reputationScore += type == "article" ? 5.0 : type == "link" ? 2.0 : 0.5;
            contributor.isTrusted = contributor.reputationScore >= 50.0;

            return;
        }
    }
}

QVariantList EcoKnowledgeService::getTopContributors(int limit) {
    QVariantList list;
    QList<EcoContributor> sorted = m_communityContributors;
    std::sort(sorted.begin(), sorted.end(),
              [](const EcoContributor &a, const EcoContributor &b) {
                  return a.reputationScore > b.reputationScore;
              });

    int count = qMin(sorted.size(), static_cast<size_t>(limit));
    for (int i = 0; i < count; ++i) {
        QVariantMap map;
        map["userId"] = sorted[i].userId;
        map["username"] = sorted[i].username;
        map["displayName"] = sorted[i].displayName;
        map["reputationScore"] = sorted[i].reputationScore;
        map["articlesContributed"] = sorted[i].articlesContributed;
        map["linksSubmitted"] = sorted[i].linksSubmitted;
        map["badges"] = QVariant::fromValue(sorted[i].badges);
        map["isTrusted"] = sorted[i].isTrusted;
        list.append(map);
    }
    return list;
}

QVariantList EcoKnowledgeService::getContributorBadges(const QString &userId) {
    for (const EcoContributor &contributor : m_communityContributors) {
        if (contributor.userId == userId) {
            return QVariant::fromValue(contributor.badges);
        }
    }
    return QVariantList();
}

void EcoKnowledgeService::awardBadge(const QString &userId, const QString &badgeName) {
    for (int i = 0; i < m_communityContributors.size(); ++i) {
        if (m_communityContributors[i].userId == userId) {
            if (!m_communityContributors[i].badges.contains(badgeName)) {
                m_communityContributors[i].badges.append(badgeName);
                // Award reputation for badge
                m_communityContributors[i].reputationScore += 10.0;
                m_communityContributors[i].isTrusted = m_communityContributors[i].reputationScore >= 50.0;
                emit contributorsChanged();
                qInfo() << "[ECO-KNOWLEDGE] Badge awarded to" << userId << ":" << badgeName;
            }
            return;
        }
    }
}

// ============================================================================
// Quality Scoring
// ============================================================================

double EcoKnowledgeService::computeArticleQuality(const QString &articleId) {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        if (m_knowledgeBase[i].id == articleId) {
            EcoArticle &article = m_knowledgeBase[i];
            double score = 0.0;

            // Base quality from content length and structure
            int wordCount = article.content.split(QRegularExpression("\\s+")).size();
            score += qMin(1.0, wordCount / 500.0) * 0.2;

            // Citation quality
            score += qMin(article.citations.size() / 5.0, 1.0) * 0.3;

            // Community voting quality
            int voteScore = article.upvotes - article.downvotes;
            score += qMin(qMax(voteScore, 0) / 100.0, 1.0) * 0.2;

            // Verified status bonus
            if (article.isVerified) score += 0.15;
            if (article.isModerated) score += 0.1;
            if (article.isReadOnly) score += 0.05;

            // Contributor reputation bonus
            for (const QString &contrib : article.contributors) {
                for (const EcoContributor &c : m_communityContributors) {
                    if (c.userId == contrib) {
                        score += qMin(c.reputationScore / 100.0, 0.1);
                        break;
                    }
                }
            }

            return qMin(qMax(score, 0.0), 5.0);
        }
    }
    return 0.0;
}

double EcoKnowledgeService::computeContentQualityScore() {
    if (m_knowledgeBase.isEmpty()) return 0.0;

    double totalScore = 0.0;
    int verifiedCount = 0;
    int totalCitations = 0;

    for (const EcoArticle &article : m_knowledgeBase) {
        totalScore += article.qualityScore;
        totalCitations += article.citations.size();
        if (article.isVerified) verifiedCount++;
    }

    m_contentQualityScore = (totalScore / m_knowledgeBase.size()) * (1.0 + (double)verifiedCount / m_knowledgeBase.size()) * 0.5;
    return m_contentQualityScore;
}

void EcoKnowledgeService::recalculateAllQualityScores() {
    for (int i = 0; i < m_knowledgeBase.size(); ++i) {
        m_knowledgeBase[i].qualityScore = computeArticleQuality(m_knowledgeBase[i].id);
    }
    m_contentQualityScore = computeContentQualityScore();
    emit qualityScoreChanged();
    emit knowledgeBaseChanged();
    qInfo() << "[ECO-KNOWLEDGE] All quality scores recalculated. Average:" << m_contentQualityScore;
}

// ============================================================================
// Version Control
// ============================================================================

QVariantList EcoKnowledgeService::getArticleVersions(const QString &articleId) {
    return m_articleVersions.value(articleId, QVariantList());
}

bool EcoKnowledgeService::restoreArticleVersion(const QString &articleId, int version) {
    const QVariantList versions = m_articleVersions.value(articleId);
    for (const QVariant &v : versions) {
        QVariantMap map = v.toMap();
        if (map["version"].toInt() == version) {
            // In a real system, this would restore the content from that version
            // For now, we log the restore action
            for (int i = 0; i < m_knowledgeBase.size(); ++i) {
                if (m_knowledgeBase[i].id == articleId) {
                    addEditHistory(articleId, QString("Version restored to %1").arg(version));
                    m_knowledgeBase[i].version = version;
                    emit knowledgeBaseChanged();
                    qInfo() << "[ECO-KNOWLEDGE] Restored article" << articleId << "to version" << version;
                    return true;
                }
            }
        }
    }
    return false;
}

int EcoKnowledgeService::getCurrentVersion(const QString &articleId) {
    for (const EcoArticle &article : m_knowledgeBase) {
        if (article.id == articleId) {
            return article.version;
        }
    }
    return 0;
}

// ============================================================================
// Discussion / Comments
// ============================================================================

QString EcoKnowledgeService::addComment(const QString &articleId, const QString &comment, const QString &author) {
    QVariantList &comments = m_articleComments[articleId];
    QVariantMap commentMap;
    commentMap["id"] = QString("ECO-COM-%1").arg(comments.size() + 1, 3, 10, QChar('0'));
    commentMap["articleId"] = articleId;
    commentMap["author"] = author;
    commentMap["comment"] = comment;
    commentMap["timestamp"] = QDateTime::currentDateTime().toString(Qt::ISODate);
    commentMap["upvotes"] = 0;

    comments.append(commentMap);

    recordContribution(author, "comment", articleId);
    qInfo() << "[ECO-KNOWLEDGE] Comment added to article" << articleId << "by" << author;
    return commentMap["id"].toString();
}

QVariantList EcoKnowledgeService::getComments(const QString &articleId) {
    return m_articleComments.value(articleId, QVariantList());
}

// ============================================================================
// Getters
// ============================================================================

QVariantList EcoKnowledgeService::knowledgeBase() const {
    QVariantList list;
    for (const EcoArticle &article : m_knowledgeBase) {
        QVariantMap map;
        map["id"] = article.id;
        map["title"] = article.title;
        map["summary"] = article.summary;
        map["categories"] = QVariant::fromValue(article.categories);
        map["author"] = article.author;
        map["qualityScore"] = article.qualityScore;
        map["upvotes"] = article.upvotes;
        map["downvotes"] = article.downvotes;
        map["citations"] = QVariant::fromValue(article.citations);
        map["version"] = article.version;
        map["isVerified"] = article.isVerified;
        map["isModerated"] = article.isModerated;
        map["createdAt"] = article.createdAt.toString(Qt::ISODate);
        list.append(map);
    }
    return list;
}

QVariantList EcoKnowledgeService::userSubmittedLinks() const {
    QVariantList list;
    for (const EcoLinkSubmission &link : m_userSubmittedLinks) {
        QVariantMap map;
        map["id"] = link.id;
        map["url"] = link.url;
        map["description"] = link.description;
        map["category"] = link.category;
        map["submittedBy"] = link.submittedBy;
        map["submittedAt"] = link.submittedAt.toString(Qt::ISODate);
        map["upvotes"] = link.upvotes;
        map["downvotes"] = link.downvotes;
        map["verificationStatus"] = link.verificationStatus;
        map["isApproved"] = link.isApproved;
        list.append(map);
    }
    return list;
}

QVariantList EcoKnowledgeService::communityContributors() const {
    QVariantList list;
    for (const EcoContributor &contributor : m_communityContributors) {
        QVariantMap map;
        map["userId"] = contributor.userId;
        map["username"] = contributor.username;
        map["displayName"] = contributor.displayName;
        map["reputationScore"] = contributor.reputationScore;
        map["articlesContributed"] = contributor.articlesContributed;
        map["linksSubmitted"] = contributor.linksSubmitted;
        map["votesCast"] = contributor.votesCast;
        map["badges"] = QVariant::fromValue(contributor.badges);
        map["isTrusted"] = contributor.isTrusted;
        map["joinedAt"] = contributor.joinedAt.toString(Qt::ISODate);
        list.append(map);
    }
    return list;
}

// ============================================================================
// Private Helpers
// ============================================================================

QString EcoKnowledgeService::computeArticleSummary(const QString &content) {
    if (content.length() <= 200) return content;
    int lastSpace = content.lastIndexOf(' ', 200);
    return content.left(lastSpace > 0 ? lastSpace : 200) + "...";
}

QStringList EcoKnowledgeService::extractKeywords(const QString &text) {
    QStringList keywords;
    QRegularExpression wordRegex("\\b[A-Za-z]{4,}\\b");
    QRegularExpressionMatchIterator it = wordRegex.globalMatch(text.toLower());
    QHash<QString, int> wordCount;

    while (it.hasNext()) {
        QString word = it.next().captured();
        wordCount[word]++;
    }

    // Sort by frequency
    QVector<QPair<QString, int>> sortedWords(wordCount.begin(), wordCount.end());
    std::sort(sortedWords.begin(), sortedWords.end(),
              [](const QPair<QString, int> &a, const QPair<QString, int> &b) {
                  return a.second > b.second;
              });

    int count = qMin(sortedWords.size(), static_cast<size_t>(10));
    for (int i = 0; i < count; ++i) {
        keywords.append(sortedWords[i].first);
    }
    return keywords;
}

void EcoKnowledgeService::updateSearchIndex(const EcoArticle &article) {
    QStringList keywords = extractKeywords(article.title + " " + article.content + " " + article.summary);
    for (const QString &keyword : keywords) {
        m_searchIndex[keyword] = article;
    }
    // Also index by category
    for (const QString &cat : article.categories) {
        m_searchIndex[cat.toLower()] = article;
    }
}

void EcoKnowledgeService::removeFromSearchIndex(const EcoArticle &article) {
    QStringList keywords = extractKeywords(article.title + " " + article.content + " " + article.summary);
    for (const QString &keyword : keywords) {
        m_searchIndex.remove(keyword);
    }
    for (const QString &cat : article.categories) {
        m_searchIndex.remove(cat.toLower());
    }
}

double EcoKnowledgeService::calculateTFIDFScore(const QString &query, const EcoArticle &article) {
    QString lowerQuery = query.toLower();
    QString lowerContent = (article.title + " " + article.content + " " + article.summary).toLower();

    QStringList queryTerms = lowerQuery.split(QRegularExpression("\\s+"), Qt::SkipEmptyParts);
    int matchCount = 0;

    for (const QString &term : queryTerms) {
        if (lowerContent.contains(term)) {
            matchCount++;
        }
    }

    if (queryTerms.isEmpty()) return 0.0;
    return static_cast<double>(matchCount) / static_cast<double>(queryTerms.size());
}

EcoCitation EcoKnowledgeService::parseUrlToCitation(const QString &url) {
    EcoCitation citation;
    citation.sourceUrl = url;
    citation.title = url; // Would be fetched in real system
    citation.publisher = QUrl(url).host();
    return citation;
}
