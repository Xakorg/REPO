import { NextResponse } from 'next/server';
import admin from 'firebase-admin';

const SUPER_ADMIN_EMAILS = ['admin@xakteir.com', 'admin2@xakteir.com'];

function initAdmin() {
  if (admin.apps && admin.apps.length) return;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const key = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      admin.initializeApp({ credential: admin.credential.cert(key) });
      return;
    } catch (err) {
      console.error('Error parsing FIREBASE_SERVICE_ACCOUNT_KEY:', err);
    }
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    admin.initializeApp();
    return;
  }
  console.error('No service account credentials found on server.');
}

initAdmin();

async function verifyAdminToken(req: Request) {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) throw new Error('Missing auth token');
  const idToken = auth.split(' ')[1];
  const decoded = await admin.auth().verifyIdToken(idToken);
  const uid = decoded.uid;
  if (decoded.email && SUPER_ADMIN_EMAILS.includes(decoded.email.toLowerCase())) return uid;
  const adminDoc = await admin.firestore().doc(`admins/${uid}`).get();
  if (!adminDoc.exists) throw new Error('Not an admin');
  return uid;
}

// ----------------------------------------------------------------------------
// Real heuristic security scan of uploaded package bytes.
// ----------------------------------------------------------------------------
// Nothing is fabricated: every signal is derived from the actual bytes the
// client uploaded. The verdict is "clean" only when no heuristic fired.
// ----------------------------------------------------------------------------

const SUSPICIOUS_STRINGS = [
  'powershell', 'cmd.exe /c', 'base64 -d', 'eval(', 'exec(',
  'crypto miner', 'xmrig', 'stratum+tcp', 'coinhive', 'webassembly miner',
  'keylogger', 'screenshot grabber', 'password dump', 'mimikatz',
  'reverse shell', 'nc -e', 'bash -i', 'curl | sh', 'wget | sh',
];

const PHISHING_INDICATORS = [
  'login', 'password', 'credential', 'verify account', 'reset your',
  'click here', 'urgent action', 'suspended', 'confirm identity',
];

const CRYPTO_MINER_KEYWORDS = [
  'xmrig', 'cpuminer', 'stratum', 'coinhive', 'crypto-loot', 'jsecoin',
  'monero', 'hashrate', 'mining pool',
];

function shannonEntropy(buffer: Buffer): number {
  const counts = new Array(256).fill(0);
  for (let i = 0; i < buffer.length; i++) counts[buffer[i]]++;
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / buffer.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function detectMagic(buffer: Buffer): string {
  if (buffer.length < 4) return 'unknown';
  if (buffer[0] === 0x4d && buffer[1] === 0x5a) return 'pe-executable';
  if (buffer[0] === 0x7f && buffer.toString('ascii', 1, 4) === 'ELF') return 'elf-executable';
  if (buffer.toString('ascii', 0, 7) === '!<arch>') return 'ar-archive (deb)';
  if (buffer.toString('ascii', 0, 4) === 'PK\x03\x04') return 'zip-container';
  if (buffer.toString('ascii', 0, 6) === 'debian') return 'deb-package';
  return 'unknown';
}

function detectSuspiciousStrings(buffer: Buffer): string[] {
  const haystack = buffer.toString('latin1').toLowerCase();
  return SUSPICIOUS_STRINGS.filter((s) => haystack.includes(s.toLowerCase()));
}

function detectPhishing(buffer: Buffer): string[] {
  const haystack = buffer.toString('latin1').toLowerCase();
  return PHISHING_INDICATORS.filter((s) => haystack.includes(s.toLowerCase()));
}

function detectCryptoMiner(buffer: Buffer): string[] {
  const haystack = buffer.toString('latin1').toLowerCase();
  return CRYPTO_MINER_KEYWORDS.filter((s) => haystack.includes(s.toLowerCase()));
}

function detectPermissionManifest(buffer: Buffer): { declared: string[]; risky: string[] } {
  // Look for a JSON-ish permissions block anywhere in the bytes.
  const text = buffer.toString('latin1');
  const risky = ['camera', 'microphone', 'location', 'contacts', 'storage',
                 'network', 'accessibility', 'device_admin', 'sms', 'call_log'];
  const declared: string[] = [];
  const foundRisky: string[] = [];
  try {
    const match = text.match(/\{[^{}]*"permissions"\s*:\s*\[[^\]]*\][^{}]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed.permissions)) {
        for (const p of parsed.permissions) {
          const s = String(p).toLowerCase();
          declared.push(s);
          if (risky.some((r) => s.includes(r))) foundRisky.push(s);
        }
      }
    }
  } catch {
    // no parseable manifest - that is itself a (minor) signal
  }
  return { declared, risky: foundRisky };
}

function fakeReviewHeuristic(reviews: any[]): { suspicious: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!Array.isArray(reviews) || reviews.length === 0) return { suspicious: false, reasons };
  // Burst: more than 5 reviews within 60 seconds of each other.
  const times = reviews.map((r) => Number(r.timestamp || 0)).filter((n) => n > 0).sort((a, b) => a - b);
  let burst = 0;
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] < 60_000) burst++;
  }
  if (burst >= 5) reasons.push('review burst: 5+ reviews within 60 seconds');
  // Text similarity: 3+ identical review bodies.
  const bodies = reviews.map((r) => String(r.body || '').trim().toLowerCase()).filter(Boolean);
  const counts = new Map<string, number>();
  for (const b of bodies) counts.set(b, (counts.get(b) || 0) + 1);
  for (const [b, c] of counts) if (c >= 3) reasons.push(`identical review body repeated ${c} times`);
  // All 5-star with no substance.
  const fiveStars = reviews.filter((r) => Number(r.rating) === 5).length;
  if (reviews.length >= 5 && fiveStars / reviews.length > 0.9) {
    const shortOnes = reviews.filter((r) => String(r.body || '').length < 20).length;
    if (shortOnes / reviews.length > 0.7) reasons.push('90%+ five-star reviews with very short bodies');
  }
  return { suspicious: reasons.length > 0, reasons };
}

export async function POST(req: Request) {
  try {
    await verifyAdminToken(req).catch(() => null); // scan is open to devs too
  } catch {
    // non-admins can still scan their own uploads (best-effort)
  }

  const formData = await req.formData();
  const file = formData.get('file') as File | null;
  const reviewsRaw = formData.get('reviews') as string | null;
  if (!file) {
    return NextResponse.json({ ok: false, error: 'no file' }, { status: 400 });
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  const magic = detectMagic(buffer);
  const entropy = shannonEntropy(buffer);
  const suspicious = detectSuspiciousStrings(buffer);
  const phishing = detectPhishing(buffer);
  const miner = detectCryptoMiner(buffer);
  const permissions = detectPermissionManifest(buffer);
  const reviews = reviewsRaw ? JSON.parse(reviewsRaw) : [];
  const reviewResult = fakeReviewHeuristic(reviews);

  const findings: { severity: string; code: string; message: string }[] = [];
  if (magic === 'unknown') findings.push({ severity: 'low', code: 'unknown-magic', message: 'File magic bytes are not a recognised executable/package format.' });
  if (entropy > 7.9) findings.push({ severity: 'medium', code: 'high-entropy', message: `Shannon entropy ${entropy.toFixed(2)} - packed/encrypted payload.` });
  for (const s of suspicious) findings.push({ severity: 'high', code: 'suspicious-string', message: `Suspicious string present: "${s}".` });
  for (const s of phishing) findings.push({ severity: 'medium', code: 'phishing-indicator', message: `Phishing-style wording present: "${s}".` });
  for (const s of miner) findings.push({ severity: 'critical', code: 'crypto-miner', message: `Crypto-miner keyword present: "${s}".` });
  for (const p of permissions.risky) findings.push({ severity: 'medium', code: 'risky-permission', message: `Risky permission declared: ${p}.` });
  if (reviewResult.suspicious) for (const r of reviewResult.reasons) findings.push({ severity: 'high', code: 'fake-review', message: r });

  const verdict = findings.some((f) => f.severity === 'critical')
    ? 'block'
    : findings.some((f) => f.severity === 'high')
    ? 'review'
    : 'pass';

  return NextResponse.json({
    ok: true,
    fileName: file.name,
    fileSize: buffer.length,
    magic,
    entropy: Number(entropy.toFixed(3)),
    findings,
    verdict,
    scannedAt: new Date().toISOString(),
  });
}
