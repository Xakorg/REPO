"use client";

import { useEffect, useMemo, useRef } from "react";
import { useUser, useFirestore, useCollection, useMemoFirebase } from "@/firebase";
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  doc,
  serverTimestamp,
} from "firebase/firestore";
import {
  addDocumentNonBlocking,
  updateDocumentNonBlocking,
} from "@/firebase/non-blocking-updates";

/**
 * ChatDesktopBridge
 * ───────────────────────────────────────────────────────────────────────────
 * The only chat behaviour that differs between the browser and the desktop
 * .exe: on the desktop we forward incoming messages to the shell so it can
 * raise a native toast + the polished quick-reply card, and we route the
 * reply the user types in that card straight back into the right chat.
 *
 * In a plain browser `window.xakchat` never exists, so this component is a
 * no-op and the web app is completely unaffected.
 */

interface DesktopNotification {
  id: string;
  title?: string;
  message?: string;
  type?: string;
  read?: boolean;
  senderName?: string;
  senderId?: string;
  chatId?: string;
  serverName?: string;
  channelName?: string;
}

interface QuickReplyPayload {
  id?: string;
  chatId?: string;
  serverName?: string;
  channelName?: string;
  text?: string;
}

declare global {
  interface Window {
    xakchat?: {
      isDesktop?: boolean;
      platform?: string;
      notify?: (payload: Record<string, unknown>) => void;
      onQuickReply?: (cb: (payload: QuickReplyPayload) => void) => (() => void) | void;
      openExternal?: (url: string) => Promise<{ success: boolean }>;
    };
  }
}

export function ChatDesktopBridge() {
  const { user } = useUser();
  const firestore = useFirestore();
  const surfaced = useRef<Set<string>>(new Set());

  const isDesktop =
    typeof window !== "undefined" && window.xakchat?.isDesktop === true;

  const notificationsRef = useMemo(() => {
    if (!firestore || !user) return null;
    return collection(firestore, "users", user.uid, "notifications");
  }, [firestore, user]);

  const notificationsQuery = useMemoFirebase(
    () =>
      notificationsRef
        ? query(
            notificationsRef,
            where("read", "==", false),
            orderBy("timestamp", "desc"),
            limit(5)
          )
        : null,
    [notificationsRef]
  );

  const { data: notifications } = useCollection<DesktopNotification>(
    notificationsQuery as any
  );

  // Push each freshly-arrived notification to the native shell.
  useEffect(() => {
    if (!isDesktop || !notifications?.length || !window.xakchat?.notify) return;

    // Oldest first so the newest message is the last card shown.
    const ordered = [...notifications].reverse();
    for (const n of ordered) {
      if (surfaced.current.has(n.id)) continue;
      surfaced.current.add(n.id);
      window.xakchat.notify({
        id: n.id,
        title: n.title || "New message",
        body: n.message || "",
        senderName: n.senderName,
        chatId: n.chatId,
        serverName: n.serverName,
        channelName: n.channelName,
      });
    }
  }, [isDesktop, notifications]);

  // Replies typed into the desktop card are written back to the source chat.
  useEffect(() => {
    if (!isDesktop || !firestore || !user || !window.xakchat?.onQuickReply) return;

    const dispose = window.xakchat.onQuickReply((payload) => {
      const { id, chatId, text, channelName, serverName } = payload || {};
      if (!text || !chatId) return;

      addDocumentNonBlocking(collection(firestore, "chats", chatId, "messages"), {
        content: text,
        type: "text",
        senderId: user.uid,
        senderName: user.displayName?.replace(/^@+/, "") || "Member",
        senderPhoto: user.photoURL || "",
        channelId: chatId,
        channelName: channelName || serverName || "Quick reply",
        timestamp: serverTimestamp(),
      });

      if (id) {
        updateDocumentNonBlocking(
          doc(firestore, "users", user.uid, "notifications", id),
          { read: true }
        );
      }
    });

    return typeof dispose === "function" ? dispose : undefined;
  }, [isDesktop, firestore, user]);

  return null;
}
