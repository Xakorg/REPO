import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { simpleParser } from "mailparser";

/**
 * Inbound mail webhook.
 *
 * The shared secret MUST come from the environment. It was previously a literal
 * ("super-secret-key-123") committed to source, which meant anyone who could
 * read the repository could forge inbound mail into any user's mailbox. When
 * the variable is unset this route refuses ALL traffic rather than falling back
 * to a known value — a missing secret must fail closed, not open.
 */
const WEBHOOK_SECRET = process.env.EMAIL_WEBHOOK_SECRET ?? "";

export async function POST(req: Request) {
  try {
    if (!WEBHOOK_SECRET) {
      console.error("[email/receive] EMAIL_WEBHOOK_SECRET is not set; refusing all inbound mail.");
      return NextResponse.json({ error: "Inbound mail is not configured on this server." }, { status: 503 });
    }

    const authHeader = req.headers.get("x-email-webhook-secret");
    // Length first so a short/absent header cannot short-circuit the compare
    // and leak information through response timing.
    if (!authHeader || authHeader.length !== WEBHOOK_SECRET.length || authHeader !== WEBHOOK_SECRET) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { from, to, rawEmail } = await req.json();

    if (!rawEmail) {
      return NextResponse.json({ error: "No raw email provided" }, { status: 400 });
    }

    // Parse the MIME email
    const parsed = await simpleParser(rawEmail);

    // Extract the username part from "username@mail.xakteir.com"
    const targetEmail = to.toLowerCase();
    const targetUsername = targetEmail.split("@")[0];

    // Find the user in Firestore who owns this email
    // We check if the user explicitly has this 'xakteirEmail' field
    const db = getAdminDb();
    const usersRef = db.collection("users");
    
    let userId = null;
    let userEmail = null;
    
    // Check if any user has this exact email saved as xakteirEmail
    const snapshot = await usersRef.where("xakteirEmail", "==", targetEmail).limit(1).get();
    
    if (!snapshot.empty) {
      userId = snapshot.docs[0].id;
      userEmail = snapshot.docs[0].data().email;
    } else {
      // Fallback: check if the user's 'username' matches the start of the email
      const usernameSnapshot = await usersRef.where("username", "==", targetUsername).limit(1).get();
      if (!usernameSnapshot.empty) {
        userId = usernameSnapshot.docs[0].id;
        userEmail = usernameSnapshot.docs[0].data().email;
      }
    }

    if (!userId) {
      // User not found, but we still received it (Catch-all)
      console.log("Received email for unknown user:", targetEmail);
      return NextResponse.json({ success: true, message: "User not found, ignored." });
    }

    // Save the email into the root emails collection so the old UI can query it
    await db.collection("emails").add({
      senderUserId: "external",
      senderEmail: from,
      senderName: parsed.from?.text || from,
      recipientList: [targetEmail, userEmail].filter(Boolean),
      subject: parsed.subject || "No Subject",
      body: parsed.text || "",
      html: parsed.html || "",
      sentDateTime: (parsed.date || new Date()).toISOString(),
      isRead: false,
      isDeleted: false,
      isStarred: false,
      createdAt: new Date()
    });

    return NextResponse.json({ success: true });

  } catch (error: any) {
    console.error("Email receive error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
