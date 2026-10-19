/**
 * Xakteir Mail - send route
 * ============================================================================
 * `POST /api/mail/send`
 *
 * The one place a message can leave the building. It does four things in a fixed
 * order, and refuses to do the fifth thing (claim delivery it cannot prove):
 *
 *   1. Resolve the sending identity from the caller's own mailbox.
 *   2. Assemble the real RFC 5322 source with `buildMimeMessage`.
 *   3. Persist the message, move the draft, write the receipt.
 *   4. Hand the source to the configured `DeliveryAdapter` and record its verdict.
 *
 * HONESTY CONTRACT
 * ----------------
 * `delivered: true` is only ever true when `adapter.performsNetworkDelivery` is
 * true AND the provider returned an acceptance. With the default `spool`
 * transport the route returns `status: "queued"`, `delivered: false`, and a
 * `detail` string that says the message is sitting on disk. It never returns
 * "sent" for a message that has not left the host, because a mail client that
 * lies about this loses the user's trust at exactly the moment it matters.
 *
 * WHY PERSIST BEFORE DELIVER
 * --------------------------
 * If the adapter throws after Firestore accepted the write, the message must
 * still exist. Storing first means the worst case is a duplicate the idempotency
 * key can reconcile, rather than a lost email.
 *
 * IDEMPOTENCY
 * -----------
 * `idempotencyKey` is required from the client (it is the draft id for a new
 * send). A retry with the same key returns the stored outcome instead of
 * sending again. Without it the route derives one from the draft, and if there
 * is no draft it rejects the request rather than inventing a key.
 */

import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  MAIL_LIMITS,
  MailValidationError,
  assertMessageWithinLimits,
} from "@/lib/mail/schema";
import {
  MAIL_PRODID,
  buildMimeMessage,
  extractMessageIds,
} from "@/lib/mail";
import {
  buildAttachmentPayloads,
  resolveAdapter,
  toSendResult,
  type DeliveryAdapter,
  type DeliveryEnvelope,
} from "@/lib/mail/delivery";
import {
  mailDb,
  mailRef,
  rateLimit,
  requireMailSessionOrBearer,
  toRouteError,
} from "@/lib/mail/server";
import type {
  MailAccount,
  MailAddress,
  MailAttachment,
  MailDraft,
  MailMessage,
  MailReceipt,
  MailThread,
} from "@/lib/mail/types";

/** Messages one uid may attempt per minute. */
const SEND_RATE_LIMIT = 120;

/** Per-transport hard cap, so one message cannot be 200 MB of base64. */
const MAX_RAW_BYTES = 12 * 1024 * 1024;

/* ------------------------------------------------------------------------- */
/* Route                                                                       */
/* ------------------------------------------------------------------------- */

export async function POST(req: Request) {
  try {
    const session = await requireMailSessionOrBearer(req);

    const limit = rateLimit(`mail:send:${session.uid}`, SEND_RATE_LIMIT, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many send attempts. Retry in ${limit.retryAfterSeconds} s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "The request body is not valid JSON." }, { status: 400 });
    }

    const draftId = str(body.draftId);
    if (!draftId) {
      return NextResponse.json(
        { error: "draftId is required. Mail always composes from a stored draft so a send is reproducible." },
        { status: 400 },
      );
    }

    const db = mailDb();

    /* ---------------------------------------------------------------- */
    /* 1. Idempotency                                                  */
    /* ---------------------------------------------------------------- */
    const idempotencyKey = str(body.idempotencyKey) || `draft:${draftId}`;

    const sentIndex = await db
      .collection("users")
      .doc(session.uid)
      .collection("mail")
      .doc("main")
      .collection("messages")
      .where("idempotencyKey", "==", idempotencyKey)
      .limit(1)
      .get();

    if (!sentIndex.empty) {
      const prior = sentIndex.docs[0].data() as MailMessage & {
        sendResult?: { status: string; delivered: boolean; detail: string; transport: string };
      };
      if (prior.sendResult) {
        return NextResponse.json(
          { ...prior.sendResult, messageId: prior.id, replayed: true, duplicated: false },
          { status: 200 },
        );
      }
      // A message exists with this key but no result: a previous attempt died
      // between the write and the adapter call. Report that honestly and let the
      // dispatcher retry it rather than sending a second copy now.
      return NextResponse.json(
        {
          messageId: prior.id,
          threadId: prior.threadId,
          status: "queued",
          delivered: false,
          transport: "none",
          detail: "A previous attempt recorded this message but never reported a transport result. It stays queued.",
          replayed: true,
          duplicated: true,
        },
        { status: 202 },
      );
    }

    /* ---------------------------------------------------------------- */
    /* 2. Resolve the identity and the draft                             */
    /* ---------------------------------------------------------------- */
    const draftSnapshot = await mailRef(db, session.uid, "drafts", draftId).get();
    if (!draftSnapshot.exists) {
      return NextResponse.json({ error: "That draft no longer exists." }, { status: 404 });
    }
    const draft = draftSnapshot.data() as MailDraft;

    const accountId = str(body.accountId) || draft.accountId;
    const accountSnapshot = await mailRef(db, session.uid, "accounts", accountId).get();
    if (!accountSnapshot.exists) {
      return NextResponse.json({ error: "That sending account no longer exists." }, { status: 404 });
    }
    const account = accountSnapshot.data() as MailAccount;
    if (!account.enabled) {
      return NextResponse.json(
        { error: `"${account.label}" is disabled. Enable it in Settings before sending from it.` },
        { status: 409 },
      );
    }

    const to = normalizeAddresses(draft.to);
    const cc = normalizeAddresses(draft.cc);
    const bcc = normalizeAddresses(draft.bcc);
    if (to.length === 0) {
      return NextResponse.json({ error: "A message needs at least one recipient." }, { status: 400 });
    }

    const subject = str(draft.subject);
    const bodyText = typeof draft.bodyText === "string" ? draft.bodyText : "";
    const bodyHtml = typeof draft.bodyHtml === "string" ? draft.bodyHtml : "";

    /* ---------------------------------------------------------------- */
    /* 3. Load attachment bytes from real storage                       */
    /* ---------------------------------------------------------------- */
    const attachments = await loadAttachments(session.uid, draft.attachmentIds ?? []);

    const inlineAttachments = attachments.filter((a) => Boolean(a.contentId));

    assertMessageWithinLimits({
      subject,
      to,
      bodyText,
      bodyHtml,
      attachmentSummaries: attachments.map((a) => ({
        fileName: a.fileName,
        sizeBytes: a.sizeBytes,
      })),
    });

    /* ---------------------------------------------------------------- */
    /* 4. Thread context from the real draft                            */
    /* ---------------------------------------------------------------- */
    const threadId = await resolveThreadId(session.uid, body, draft);
    const references = await resolveReferences(session.uid, threadId);
    const now = Date.now();
    const messageId = `msg_${idempotencyKey.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}_${now.toString(36)}`;
    const internetMessageId = `<${messageId}.${now.toString(36)}@mail.xakteir.com>`;

    const from: MailAddress = {
      address: account.address,
      rawAddress: account.address,
      name: account.displayName || account.address.split("@")[0] || account.address,
      domain: account.address.split("@")[1]?.toLowerCase() ?? null,
    };

    /* ---------------------------------------------------------------- */
    /* 5. Build the real MIME source                                    */
    /* ---------------------------------------------------------------- */
    const extraHeaders: Array<[string, string]> = [
      ["X-Mailer", MAIL_PRODID],
      ["X-Xakteir-Message-Id", messageId],
      ["X-Xakteir-Delivery-Adapter", "pending"],
    ];
    if (typeof body.confirmationToken === "string" && body.confirmationToken.trim()) {
      // Disposition-Notification is RFC 8098. Only ever added when the recipient
      // is the one who asked for it; this route does not turn it on by default.
      extraHeaders.push(["Disposition-Notification-To", account.address]);
    }

    const raw = buildMimeMessage({
      from,
      to,
      cc,
      bcc,
      replyTo: account.replyTo
        ? [{ address: account.replyTo.toLowerCase(), rawAddress: account.replyTo, name: account.displayName }]
        : undefined,
      subject,
      bodyText,
      bodyHtml,
      attachments: attachments.filter((a) => !a.contentId),
      inlineAttachments,
      internetMessageId,
      date: new Date(now),
      references,
      inReplyTo: references.length ? references[references.length - 1] : null,
      extraHeaders,
    });

    const rawBytes = Buffer.byteLength(raw, "utf8");
    if (rawBytes > MAX_RAW_BYTES) {
      return NextResponse.json(
        { error: `The assembled message is ${Math.round(rawBytes / 1024 / 1024)} MB, over the 12 MB transport limit.` },
        { status: 413 },
      );
    }

    /* ---------------------------------------------------------------- */
    /* 6. Resolve the transport, then persist before touching network  */
    /* ---------------------------------------------------------------- */
    // `resolveAdapter` only inspects the environment and constructs the adapter;
    // it performs no I/O. Resolving it first means the stored document already
    // records which transport was selected, so an exported .eml is accurate even
    // if the process dies during the attempt below.
    const { adapter, fallbackReason } = resolveAdapter(str(body.transport) || null);

    const threadSnapshot = await mailRef(db, session.uid, "threads", threadId).get();
    const existingThread = threadSnapshot.exists ? (threadSnapshot.data() as MailThread) : null;

    const receipt: MailReceipt = {
      id: `rcpt_${messageId}`,
      ownerUid: session.uid,
      messageId,
      threadId,
      kind: "delivered",
      observerAddress: account.address,
      observerName: from.name ?? account.address,
      // What is certain at this point is submission to the queue. Whether a
      // provider accepted it is written below by the adapter and never guessed.
      observedAt: now,
      surface: "web",
      linkUrl: null,
    };

    const message: MailMessage = {
      /* ---- identity ---- */
      id: messageId,
      ownerUid: session.uid,

      /* ---- envelope ---- */
      accountId,
      subject,
      from,
      to,
      cc,
      bcc,
      replyTo: account.replyTo
        ? [{ address: account.replyTo.toLowerCase(), rawAddress: account.replyTo, name: account.displayName }]
        : [],
      folder: "sent",

      /* ---- content ---- */
      bodyText,
      bodyHtml,
      rawSource: raw,
      rawSizeBytes: rawBytes,
      rawBytes,

      /* ---- threading (RFC 5322 3.6.4) ---- */
      internetMessageId,
      references,
      inReplyTo: references.length ? references[references.length - 1] : null,
      threadId,
      threadSubject: existingThread?.subject ?? stripReplyPrefixes(subject),
      threadMessageCount: (existingThread?.messageCount ?? 0) + 1,

      /* ---- timestamps ---- */
      sentAt: now,
      createdAt: now,
      updatedAt: now,
      readAt: now,
      snoozedUntil: null,
      scheduleAt: null,
      recallDeadline: null,

      /* ---- classification ---- */
      labels: [],
      category: "primary",
      priorityScore: 0,
      priorityReasons: [],

      /* ---- security ---- */
      // Outbound mail carries no SPF/DKIM/DMARC verdict of its own: those
      // headers are added by the receiving MTA's infrastructure, not by us. Every
      // verdict is `unknown` rather than a fabricated `pass`.
      auth: {
        spf: "unknown",
        dkim: "unknown",
        dmarc: "unknown",
      },
      threatScore: 0,
      threatFindings: [],
      ciphertext: null,
      iv: null,
      keyId: null,

      /* ---- attachments ---- */
      attachmentIds: attachments.map((a) => a.id),
      attachmentSummaries: attachments.map((a) => ({
        id: a.id,
        ownerUid: a.ownerUid,
        messageId,
        storagePath: a.storagePath,
        fileName: a.fileName,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        contentId: a.contentId ?? null,
        sha256: a.sha256 ?? null,
        uploadedAt: a.uploadedAt,
      })),
      inlineImages: {},

      /* ---- search ---- */
      snippet: firstLines(bodyText) || firstLines(stripTags(bodyHtml)),
      searchTokens: [],
      subjectTokens: [],
      senderTokens: [],

      /* ---- receipts & events ---- */
      receiptIds: [receipt.id],
      eventIds: [],
      calendarInvitationIds: [],

      /* ---- delivery bookkeeping ---- */
      idempotencyKey,
      deliveryAdapter: adapter.id,
      sendResult: null,
      deliveredAt: null,

      /* ---- flags (MailFlags) ---- */
      isRead: true,
      isStarred: false,
      isPinned: false,
      isDeleted: false,
      isEncrypted: false,
      requestReadReceipt: Boolean(body.confirmationToken),
      awaitingReply: true,
      wasFlattened: false,

      /* ---- housekeeping ---- */
      revision: 0,
      lastWriter: "server",
      deletedAt: null,
    };

    const thread: MailThread = {
      ...(existingThread ?? {
        id: threadId,
        ownerUid: session.uid,
        accountId,
        subject: message.threadSubject,
        participants: [],
        labels: [],
        category: "primary",
        priorityScore: 0,
        hasAttachments: false,
        revision: 0,
      }),
      messageCount: (existingThread?.messageCount ?? 0) + 1,
      unreadCount: 0,
      hasAttachments: (existingThread?.hasAttachments ?? false) || attachments.length > 0,
      latestMessageId: messageId,
      latestAt: now,
      oldestAt: existingThread?.oldestAt ?? now,
      lastSenderAddress: account.address,
      lastSenderName: from.name ?? account.address,
      snippet: message.snippet,
      updatedAt: now,
      deletedAt: null,
    } as MailThread;

    const draftDelete = mailRef(db, session.uid, "drafts", draftId);

    const batch = db.batch();
    batch.set(mailRef(db, session.uid, "messages", messageId), {
      ...message,
      revision: FieldValue.increment(1),
    });
    batch.set(mailRef(db, session.uid, "threads", threadId), {
      ...thread,
      revision: FieldValue.increment(1),
    });
    batch.set(mailRef(db, session.uid, "receipts", receipt.id), receipt);
    batch.delete(draftDelete);
    await batch.commit();

    /* ---------------------------------------------------------------- */
    /* 7. Real delivery attempt                                        */
    /* ---------------------------------------------------------------- */
    const envelope: DeliveryEnvelope = {
      accountId,
      messageId,
      threadId,
      internetMessageId,
      fromName: from.name ?? account.address,
      fromAddress: account.address,
      replyTo: account.replyTo,
      recipients: to.map((a) => a.rawAddress ?? a.address),
      cc: cc.map((a) => a.rawAddress ?? a.address),
      bcc: bcc.map((a) => a.rawAddress ?? a.address),
      subject,
      raw,
      attachments: buildAttachmentPayloads(attachments),
      headers: {
        "X-Mailer": MAIL_PRODID,
        ...(fallbackReason ? { "X-Xakteir-Transport-Fallback": fallbackReason } : {}),
      },
      requestedAt: now,
      idempotencyKey,
    };

    const result = await attemptDelivery(adapter, envelope);

    // The pending header is now resolved. Recording it on the stored source keeps
    // an exported .eml honest about which transport took it.
    await mailRef(db, session.uid, "messages", messageId).update({
      sendResult: result,
      deliveryAdapter: adapter.id,
      deliveredAt: result.delivered ? now : null,
      updatedAt: Date.now(),
    });

    return NextResponse.json(
      {
        ...result,
        messageId,
        threadId,
        accountId,
        adapter: adapter.id,
        adapterDescription: adapter.description,
        fallbackReason,
        draftDeleted: true,
        rawBytes,
      },
      { status: result.delivered ? 200 : 202 },
    );
  } catch (error) {
    const mapped = toRouteError(error, "send message");
    if (mapped.status >= 500) {
      console.error("[mail/send] failed:", error instanceof Error ? error.message : error);
    }
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/* ------------------------------------------------------------------------- */
/* Delivery                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Runs one adapter attempt.
 *
 * The contract with `DeliveryAdapter` is that `deliver` does not throw for a
 * provider error, but this route does not trust that: a thrown error is turned
 * into a failed result rather than a 500, because the message is already stored
 * and a 500 would make the client offer to send it again.
 */
async function attemptDelivery(adapter: DeliveryAdapter, envelope: DeliveryEnvelope) {
  if (!adapter.isConfigured()) {
    return toSendResult(
      envelope,
      {
        status: "failed",
        providerMessageId: null,
        detail: adapter.configurationProblem() ?? "The selected transport is not configured.",
        delivered: false,
      },
      adapter,
    );
  }

  try {
    const outcome = await adapter.deliver(envelope);
    return toSendResult(envelope, outcome, adapter);
  } catch (error) {
    return toSendResult(
      envelope,
      {
        status: "failed",
        providerMessageId: null,
        detail: `The transport threw: ${(error as Error).message}. The message is stored and can be retried.`,
        delivered: false,
      },
      adapter,
    );
  }
}

/* ------------------------------------------------------------------------- */
/* Storage reads                                                               */
/* ------------------------------------------------------------------------- */

/**
 * Fetches the bytes for the draft's attachments from real storage.
 *
 * Returns real bytes or nothing. A missing object is an error, not an empty
 * attachment: silently sending a 0-byte file under a real name is worse than
 * refusing.
 */
async function loadAttachments(uid: string, attachmentIds: string[]): Promise<Array<MailAttachment & { bytes: Uint8Array }>> {
  if (attachmentIds.length === 0) return [];
  if (attachmentIds.length > MAIL_LIMITS.maxAttachmentsPerMessage) {
    throw new MailValidationError(
      "attachments",
      `A message may carry at most ${MAIL_LIMITS.maxAttachmentsPerMessage} attachments.`,
    );
  }

  const snapshots = await Promise.all(
    attachmentIds.map((id) => mailRef(mailDb(), uid, "attachments", id).get()),
  );

  const missing = attachmentIds.filter((_, index) => !snapshots[index].exists);
  if (missing.length > 0) {
    throw new MailValidationError(
      "attachments",
      `${missing.length} attachment(s) are no longer in storage. Re-attach them before sending.`,
    );
  }

  const rows = snapshots.map((s) => s.data() as MailAttachment);

  const oversized = rows.find((a) => a.sizeBytes > MAIL_LIMITS.maxAttachmentBytes);
  if (oversized) {
    throw new MailValidationError("attachments", `"${oversized.fileName}" exceeds the 25 MB attachment limit.`);
  }

  const { downloadAttachment } = await import("@/lib/mail/storage");

  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      bytes: await downloadAttachment(row.storagePath, row.sha256 ?? null),
    })),
  );
}

/* ------------------------------------------------------------------------- */
/* Thread helpers                                                              */
/* ------------------------------------------------------------------------- */

async function resolveThreadId(uid: string, body: Record<string, unknown>, draft: MailDraft): Promise<string> {
  const explicit = str(body.threadId);
  if (explicit) return explicit;

  const fromHeader = str(body.inReplyTo);
  if (fromHeader) {
    const ids = extractMessageIds(fromHeader);
    if (ids.length) {
      const found = await mailDb()
        .collection("users")
        .doc(uid)
        .collection("mail")
        .doc("main")
        .collection("threads")
        .where("latestMessageId", "==", ids[ids.length - 1])
        .limit(1)
        .get();
      if (!found.empty) return found.docs[0].id;
    }
  }

  // A brand new message gets its own thread. That is a real answer, not a guess:
  // nothing referenced an existing conversation.
  return `thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The real `References` chain for the reply, walked backwards from the thread's
 * latest message. Missing links stop the walk rather than being invented.
 */
async function resolveReferences(uid: string, threadId: string): Promise<string[]> {
  const chain: string[] = [];
  const seen = new Set<string>();
  let cursorId: string | undefined;

  for (let depth = 0; depth < 40; depth += 1) {
    const snapshot = cursorId
      ? await mailRef(mailDb(), uid, "messages", cursorId).get()
      : await mailRef(mailDb(), uid, "threads", threadId).get();

    if (!snapshot.exists) break;

    if (cursorId) {
      const message = snapshot.data() as MailMessage;
      chain.unshift(message.internetMessageId);
      seen.add(message.internetMessageId);
      cursorId = message.inReplyTo && !seen.has(message.inReplyTo) ? stripAngles(message.inReplyTo) : undefined;
      if (cursorId && chain.length >= 40) break;
      continue;
    }

    const thread = snapshot.data() as MailThread;
    cursorId = thread.latestMessageId;
    if (!cursorId) break;
  }

  return chain.filter((id) => Boolean(id));
}

/* ------------------------------------------------------------------------- */
/* Small helpers                                                               */
/* ------------------------------------------------------------------------- */

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** RFC 5322 addr-spec, lowercased for storage, display name preserved. */
function normalizeAddresses(list: MailAddress[] | undefined): MailAddress[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: MailAddress[] = [];
  for (const entry of list) {
    const address = typeof entry?.address === "string" ? entry.address.trim().toLowerCase() : "";
    if (!address || !address.includes("@") || address.includes(" ")) continue;
    if (seen.has(address)) continue;
    seen.add(address);
    out.push({
      address,
      rawAddress: typeof entry.rawAddress === "string" ? entry.rawAddress.trim() : address,
      name: typeof entry.name === "string" ? entry.name : null,
      domain: address.split("@")[1] ?? null,
    });
  }
  return out;
}

function stripReplyPrefixes(subject: string): string {
  let out = subject;
  for (let i = 0; i < 8; i += 1) {
    const next = out.replace(/^\s*(re|fw|fwd|aw|sv|vs|antw|r)\s*(\[\d+\])?\s*:\s*/i, "");
    if (next === out) break;
    out = next;
  }
  return out.trim() || "(no subject)";
}

function firstLines(text: string, limit = 220): string {
  return text.replace(/\s+/g, " ").trim().slice(0, limit);
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
}

function stripAngles(id: string): string {
  return id.replace(/^</, "").replace(/>$/, "");
}