# Xakteir Sync — Wire Format

**Status:** normative. Protocol version `1`.

This document is the contract between every Xakteir client: the Next.js web app,
VoltraMax (Qt/C++ desktop), and VoltraPlay. It describes the Firestore paths, the
operation-log record, the merge semantics, tombstone and garbage-collection
rules, and enough pseudocode for a C++ port to interoperate byte-for-byte.

Where this document and the TypeScript disagree, **this document is right** and
the TypeScript is a bug.

---

## 1. Design goals

1. **Offline is the default, not an error state.** Every mutation is durable
   locally before it is attempted remotely. The network is a convenience, not a
   precondition.
2. **No clocks.** Wall-clock timestamps exist in every record but are **never**
   used to resolve an ordering question. Devices drift, and a laptop that
   disagrees with a phone by four seconds must not win an argument about who
   edited a paragraph more recently. Ordering uses `(seq, dev)` only.
3. **Convergence over cleverness.** Given the same set of operations, every
   replica must reach the same document state regardless of the order in which
   it received them. This is the property the whole design exists to provide.
4. **Never lose a human's words.** When a merge cannot reconcile two edits, both
   are kept, both are shown, and a human decides. Silent discard is a bug.
5. **Portable.** No client-only encoding, no client-only types. A C++ client
   reading only this document must be able to produce a byte-identical log.

### 1.1 What this is *not*

It is not a CRDT in the formal sense. There is no commutative semilattice, no
state-based or operation-based CRDT convergence proof, and no vector clock.

It is a **field-granular last-writer-wins log with a three-way merge for text**,
made convergent by a total order on write stamps and by folding operations in a
canonical order. That is an honest description and it has honest weaknesses,
enumerated in §9.

---

## 2. Firestore layout

Two roots. **Private** documents live under the owning uid. **Shared**
documents live under a top-level collection so collaborators can reach them
without being inside the owner's user document.

### 2.1 Private scope

```
users/{uid}/sync_docs/{docId}          merged head snapshot (derived cache)
users/{uid}/sync_ops/{opId}            append-only operation log
users/{uid}/sync_tombs/{docId}         deletion tombstones
users/{uid}/sync_devices/{deviceId}    device registry
users/{uid}/sync_presence/{presenceId} presence heartbeats
users/{uid}/sync_attachments/{attId}   attachment metadata
users/{uid}/sync_versions/{versionId}  version snapshots
```

**These are all depth-3 paths of the form `/users/{userId}/{collectionName}/{docId}`
and are therefore already covered by the generic owner rule in the existing
`firestore.rules`.** No new rules are needed for private notes or private suite
documents. Verify before shipping:

```js
match /users/{userId}/{collectionName}/{docId} {
  allow read, write: if isOwner(userId);
}
```

If that block is absent, the sync layer will fail with `permission-denied` and
the status badge will read `error`. That is the intended failure mode: it is
loud, not silent.

### 2.2 Shared scope

```
shared_docs/{docId}                     shared head snapshot (derived cache)
shared_docs/{docId}/ops/{opId}          shared operation log
shared_docs/{docId}/acl/{principal}     per-user permission
shared_docs/{docId}/audit/{eventId}     audit trail entries
shared_links/{linkId}                   share-link resolution record
```

**These DO require new rules.** See §10 for the exact block to paste into
`firestore.rules`. Do not deploy the share feature before those rules exist.

### 2.3 Attachment bytes

```
xak/{uid}/{scope}/{docId}/{attachmentId}/chunk-{index:05d}
```

`scope` is `user` or `shared`. `index` is zero-padded to five digits so Storage
listing sorts correctly. See §8.

---

## 3. Identifiers

| Identifier | Form | Bits | Notes |
|---|---|---|---|
| `deviceId` | 24 lowercase hex characters | 96 | Generated once, persisted locally, stable for the install lifetime. Never leaves the device unencrypted except inside operation records. |
| `docId` | `{prefix}_{base36}` | ~72 | Prefixes: `note`, `nb` (notebook), `wr` (write), `sl` (slides), `sh` (sheets), `fm` (forms), `as` (asset), `set` (settings), `ver` (version), `att` (attachment). Max 64 characters. |
| `opId` | `{scope}_{docId}_{seq:09p36}_{deviceId}` | — | See §3.1. Max 1500 bytes. |
| `principal` | Firebase uid, or `anon:{token}` | — | Used as the `acl` subcollection key. |

Every generated identifier uses only `[A-Za-z0-9_.~-]`. Any other byte in a
caller-supplied id is percent-escaped as `_XX` (uppercase hex) before it is
placed into a Firestore path, because Firestore document ids cannot contain `/`.

### 3.1 The operation id is the idempotency key

```
opId = escape(scope) + "_" + escape(docId) + "_" + pad9_base36(seq) + "_" + escape(deviceId)
```

`pad9_base36` left-pads the base-36 sequence to nine characters so lexical
ordering of ids matches numeric ordering of sequences.

Because `opId` is derived from `(scope, docId, seq, deviceId)` — all of which are
immutable once the operation exists — **a retried write targets the same
document**. Pushes therefore use `create()`, and an `ALREADY_EXISTS` response is
treated as success. This is what makes the outbox safe to flush an arbitrary
number of times.

A native port must reproduce this construction exactly. It is the only place in
the protocol where a hash is not used, precisely because it must be
reproducible in both directions.

---

## 4. The operation record

One Firestore document at `users/{uid}/sync_ops/{opId}`, or at
`shared_docs/{docId}/ops/{opId}`.

```jsonc
{
  "v":    1,                  // protocol version, integer
  "seq":  1042,               // per-device monotonic sequence, integer >= 1
  "dev":  "3f9a1c7e20b4d58e9011",   // 24 lowercase hex
  "scope": "user",            // "user" | "shared"
  "doc":  "note_7k2m9x1",     // document id
  "kind": "note",             // document kind (see §4.1)
  "ops": [                    // field operations, 1..512 entries
    {
      "f": "title",           // field name, non-empty
      "v": { "k": "str", "s": "Shopping list", "h": "1a2b3c4d5e6f7081" },
      "d": false,             // true => this operation DELETES the field
      "ts": 1767225600123     // writer's wall clock, advisory only
    }
  ],
  "ts":   1767225600123,      // writer's wall clock, advisory only
  "opId": "user_note_7k2m9x1_00000sba_devid",
  "tomb": true                // present and true => whole-document delete
}
```

Rules a writer must obey:

- `seq` increases by exactly 1 per operation, monotonically, per `dev`, forever.
  It is allocated inside a single IndexedDB readwrite transaction (web) or a
  single `BEGIN IMMEDIATE` transaction (native), so two tabs or two processes
  cannot mint the same `seq`.
- `ops` is never empty and never exceeds 512 entries. An empty write is not
  written at all.
- `ts` is the writer's `CLOCK_REALTIME` / `Date.now()`. It is **never** read
  during merge.
- `tomb`, when present, deletes the whole document. Field operations in the same
  record are ignored when `tomb` is true.
- Once written, an operation is **never mutated**. Not for compaction, not for
  re-ordering, not for a nicer delta. Immutability is what makes retries free.

### 4.1 Document kinds

| Kind | App | Typical fields |
|---|---|---|
| `note` | Notes | `title`, `body`, `notebookId`, `tags`, `checklist`, `links`, `colour`, `locked`, `inkIndex`, `dailyDate`, `trashed` |
| `notebook` | Notes | `name`, `parentId`, `order`, `colour`, `icon`, `settings` |
| `suite.write` | Write | `title`, `body`, `outline`, `assets`, `wordGoal` |
| `suite.slides` | Slides | `title`, `theme`, `slides` (json), `aspect` |
| `suite.sheets` | Sheets | `title`, `cells`, `formulas`, `ranges` |
| `suite.forms` | Forms | `title`, `schema`, `settings` |
| `suite.asset` | Suite | `name`, `mime`, `attachmentId`, `meta` |
| `suite.formula` | Sheets | `name`, `expr`, `docset` |
| `settings` | any | arbitrary |

Fields not listed here are allowed. An unknown field is stored, merged and
ignored by clients that do not understand it, which is how forward compatibility
works.

### 4.2 The field value

Every field value is a flat object with a discriminator `k`. There is exactly
one meaningful member.

| `k` | Member | Meaning |
|---|---|---|
| `str` | `s: string` | UTF-8 text. Mergeable with a three-way merge. |
| `num` | `n: number` | Finite double. Non-finite is rejected at write time. |
| `bool` | `b: boolean` | True/false. |
| `json` | `j: string` | A JSON **document encoded as a string**. Treated as an opaque scalar. |
| `bytes` | `y: string` | base64 of raw bytes. Used by ink when strokes are batched. |
| `null` | — | Explicit null. `h: "n"`. |

Every value carries `h`, a content hash (§6.1). A receiver that is handed a
`str` value can verify it arrived intact.

**Never put `undefined` on the wire.** Absence is a tombstone (§7). A key that
is present with a null value is a different thing from a key that is absent, and
the merge treats them differently.

---

## 5. Fold order and convergence

To fold a batch of operations into a head:

1. Sort the batch by `(seq, dev)`, ascending. Ties on `seq` break on `dev`
   comparing the 24 hex characters as a byte string.
2. Start from the existing head, or from an empty head if none exists.
3. For each operation in order, apply §5.1 (document) then §5.2 (fields).
4. Update `rev = max(rev, op.seq)` and `revTs = max(revTs, op.ts)`.

Because sorting is a total order on a deterministic key, and field merge (§6) is
a pure function of `(current value, current clock, incoming operation, incoming
clock)`, **any two replicas that have seen the same set of operations compute the
same head.** Arrival order is irrelevant. That is the convergence guarantee, and
it is the only guarantee this system makes.

### 5.1 Document-level tombstone

```
if op.tomb:
    if head.deleted and (op.seq, op.dev) <= (head.deletedSeq, head.deletedDev):
        ignore            # an older delete loses to a newer one
    else:
        head.deleted  = true
        head.deletedAt = op.ts
        head.deletedSeq = op.seq
        head.deletedDev = op.dev
```

A subsequent **non**-tomb operation resurrects the document unconditionally.
This is intentional: a user editing a note they just trashed expects it to
return, and that edit carries a strictly greater stamp than the delete.

### 5.2 Field-level merge

Let `cur` be the value in the head, `curClock` its stamp, `inc` the incoming
value, `incClock` the incoming stamp.

```
if cur is absent:
    take inc
else if stamp(incClock) <= stamp(curClock):
    keep cur
else if inc is a str and cur is a str and inc.d == false and cur.h != "x":
    merged, regions = threeWayMerge(cur.s, inc.s)     # §6.2
    take merged
    if regions is non-empty:
        emit ConflictReport
else:
    take inc
```

`stamp(a, b)` compares `a.seq` to `b.seq` first, then `a.dev` to `b.dev`.

**Ink.** Each stroke is its own field: `ink/{strokeId}`. Two devices drawing at
the same time write different field names, so neither overwrites the other and
LWW keeps both. Erasing writes a tombstone on that one field. This is why
concurrent drawing needs no special case anywhere in the protocol.

---

## 6. Conflict semantics

### 6.1 Content hash

`h` is FNV-1a over the UTF-8 bytes of the canonical form of the value, folded to
64 bits and rendered as 16 lowercase hex characters:

```
h1 = 0x811c9dc5, h2 = 0x01000193          # two independent 32-bit lanes
for each byte b of the UTF-8 encoding:
    h1 = (h1 XOR (b & 0xFF))       * 0x01000193  mod 2^32
    h2 = (h2 XOR ((b >> 8) & 0xFF)) * 0x01000193  mod 2^32
return hex(h1) || hex(h2)
```

This is **not** a cryptographic hash. It is a change detector and a corruption
tripwire. A native port must produce identical output or every delta will fail
its base check and every operation will fall back to a full replacement.

### 6.2 Three-way merge for text

Only reached when both sides changed a `str` field and the incoming stamp wins.
Inputs: `cur` (the common ancestor, i.e. what is in the head), `inc` (the remote
value). Note that in this protocol the head *is* the ancestor: there is no
separate base version retained, because LWW guarantees the head is the value the
losing device would have based its edit on.

```
threeWayMerge(base, remote):
    if base == remote:      return (base, [])
    if inc == base:         return (inc, [])     # handled by caller
    if base == remote:      return (base, [])

    # 1. Trim the shared prefix and suffix. Almost every real edit to a long
    #    text field is a small insertion in the middle, and this reduces it to a
    #    merge with no conflicts at all.
    prefix = longest common prefix of base and inc
    suffix = longest common suffix of base and inc, not overlapping prefix
    baseCore  = base [len(prefix) .. len(base)  - len(suffix))
    incCore   = inc  [len(prefix) .. len(inc)   - len(suffix))

    # 2. Pure insert at the same point on both sides, different text: keep both
    #    in a deterministic order and report a region.
    if incCore == "":
        return (prefix + baseCore + suffix, [])

    # 3. Otherwise align both cores against baseCore with an LCS and walk the
    #    three-way alignment. A change only one side made is taken as-is. A
    #    change both sides made identically is taken once. A change both sides
    #    made differently is a conflict.
    ...
```

Divergent regions are written into the merged value wrapped in literal markers:

```
XAKTEIR-CONFLICT<local text>/XAKTEIR-CONFLICTXAKTEIR-CONFLICT<remote text>/XAKTEIR-CONFLICT
```

and a `ConflictReport` is raised:

```jsonc
{
  "doc":       "note_7k2m9x1",
  "field":     "body",
  "merged":    "...the full merged string, markers included...",
  "regions": [
    { "offset": 412, "local": "their sentence", "remote": "our sentence",
      "reason": "Both devices changed the same region and the changes are not compatible." }
  ],
  "detectedAt": 1767225600123
}
```

**The markers stay in the stored value.** Stripping them would be a fourth write
that could race with a third device's edit. The editor renders them as inline
markers and offers Keep-mine / Keep-theirs / Edit-manually; resolving writes a
fresh operation with a strictly greater stamp, which converges.

When a document has an open report, the engine's status becomes `conflict` and
the badge is fuchsia. It does not clear on its own.

### 6.3 Structured fields do not merge

A `json` field is an opaque scalar. Concurrent edits to two different slides of
one deck therefore resolve to whichever write has the higher stamp; the other is
discarded without a report, because LWW on a scalar is not a conflict.

This is a deliberate trade-off and it has a cost. A client that needs finer
behaviour splits the structure across more fields: `slides/0/title`,
`slides/1/title`, and so on. Do that, and the two edits merge for free.

---

## 7. Deletion and garbage collection

A delete is an operation with `tomb: true`. It propagates like any other
operation, so a device that was offline for a week learns about it on its next
pull.

A tombstone may be removed only when **all** of the following hold:

1. It is older than `TOMB_GC_GRACE_MS` = 30 days.
2. Every registered device in `users/{uid}/sync_devices` has `lastSeq >=
   tombRev`. The minimum is used, which is conservative on purpose.
3. The device registry itself has not been stale for more than 7 days. If no
   device has checked in for a week we assume an unregistered device exists and
   retain the tombstone.

Only then are the tombstone, the head and the operation records hard-deleted.

**A device that has been offline longer than the grace period can resurrect a
deleted document.** That is a real, accepted limitation: the alternative is
keeping tombstones forever, and this system prefers a visible, explainable
failure ("this came back from the dead") to silent data loss. Version snapshots
(§9.3) are the mitigation.

---

## 8. Attachments

Bytes never enter the operation log. A document carries a **reference**:

```jsonc
{ "id": "att_...", "name": "diagram.png", "mime": "image/png",
  "size": 1843200, "sha256": "9f86d0..." }
```

in a `str` field named `attachments/{slot}`.

The bytes are split into fixed-size chunks (default 8 MiB, ceiling 64 MiB) and
each chunk is a separate Storage object at the path in §2.3. Upload state is
persisted locally after **every** completed chunk, so an interrupted upload
loses at most one chunk.

### 8.1 Why chunks are separate objects

The Firebase JS SDK's `uploadBytesResumable` cannot resume at an arbitrary
byte offset: it retries a whole task from the beginning. GCS's native resumable
session *can* resume with `startAfter`, but no browser SDK exposes that.

So the web client uses independent objects per chunk. A Qt client has
`QNetworkAccessManager` and can use a single resumable session with
`startAfter`, which is more efficient on a large file — and which this document
permits, because §2.3's layout is chunk-addressed either way. A Qt client that
uses a single session must still write the same `chunkCount`, `chunkSize` and
per-chunk indices into the attachment metadata so a web client can read the file.

`sha256` over the whole plaintext file lets any client verify integrity before
declaring the attachment complete, and lets a client detect that two uploads are
the same file.

### 8.2 Encrypted attachments

For an attachment on a locked note the plaintext of each chunk is replaced by
the sealed envelope of §6 of the crypto notes. The envelope descriptor is stored
in the attachment metadata, not in the object path, so the object is
indistinguishable from any other chunk.

---

## 9. Known limitations, stated plainly

1. **No clock.** Ordering is `(seq, dev)`. A device that has been offline for a
   month and generates a burst of edits gets a very high `seq` and therefore wins
   any LWW comparison against a device that is barely using its device — even if
   the offline device's edits are older. Three-way merging rescues text; scalars
   do not merge at all.
2. **`json` fields do not merge** (§6.3).
3. **The head *is* the merge base.** There is no retained ancestor version, so a
   merge cannot distinguish "edited from the same base" from "edited from a base
   that had already drifted". In practice the drift is small because the fold is
   idempotent.
4. **GC can resurrect** (§7).
5. **Presence is advisory.** A heartbeat is not a lock. Two devices can be
   "editing" the same field; §6 is what keeps that safe, not presence.
6. **A conflict is not resolved automatically and does not time out.** A report
   stays open until a human acts. This is intentional.
7. **The head cache can be rebuilt but the log cannot be pruned.** Only tombstone
   GC removes operations. A busy document's log grows monotonically.

### 9.3 Mitigations that ship

- Automatic version snapshots every N operations and on every manual save, so a
  wrong LWW resolution is recoverable.
- The version history panel shows which device produced each version.
- An automatic snapshot is taken immediately before a merge that produces a
  conflict, so the pre-merge state is always recoverable.

---

## 10. Firestore rules to add

`firestore.rules` is **not** edited by this task. Paste this block manually.
It grants access only to the shared-scope collections; §2.1 explains why private
scope needs nothing.

```js
// ---------------------------------------------------------------------------
// Xakteir Sync — shared document scope.
// Requires helpers: isSignedIn(), hasValidUid(), isOwner(userId).
// Add `resource` to the existing ruleset if your rules use it; the reads below
// fall back to the doc's own data.
// ---------------------------------------------------------------------------

function sharedDocId() {
  return resource.data.docId;      // see note below
}

// Reads the head document for a shared doc without requiring it to exist yet.
function shared() {
  return get(/databases/$(database)/documents/shared_docs/$(resource.data.docId));
}

match /shared_docs/{docId} {
  // The owner always has full control.
  allow get, list: if isSignedIn() &&
                   (resource.data.ownerId == request.auth.uid ||
                    resource.data.editors.hasAny([request.auth.uid]));

  allow create: if isSignedIn() &&
                   request.resource.data.ownerId == request.auth.uid;

  allow update: if isSignedIn() &&
                   (resource.data.ownerId == request.auth.uid ||
                    resource.data.editors.hasAny([request.auth.uid]));

  allow delete: if isSignedIn() && resource.data.ownerId == request.auth.uid;

  // Operations. A member of the document's editor set may append.
  match /ops/{opId} {
    allow read: if isSignedIn() &&
                   sharedDoc().data.editors.hasAny([request.auth.uid]);
    allow create: if isSharedEditor();
    // Operations are immutable. No update, no delete, ever.
    allow update, delete: if false;
  }

  // Access control. Only the owner may change it.
  match /acl/{principal} {
    allow read: if isSharedEditor();
    allow write: if isSignedIn() &&
                   get(/databases/$(database)/documents/shared_docs/$(docId)).data.ownerId == request.auth.uid;
  }

  // Audit trail. Append-only, same as operations.
  match /audit/{eventId} {
    allow read: if isSharedEditor();
    allow create: if isSignedIn() &&
                    get(/databases/$(database)/documents/shared_docs/$(docId)).data.editors.hasAny([request.auth.uid]);
    allow update, delete: if false;
  }
}

// Presence. Any signed-in user may write their own heartbeat and read others'.
match /shared_presence/{presenceId} {
  allow read: if isSignedIn();
  allow create, update: if isSignedIn() &&
                          request.resource.data.uid == request.auth.uid;
  allow delete: if isSignedIn() && resource.data.uid == request.auth.uid;
}

// Share links. Publicly readable (that is the point) but writable only by the
// account that owns the document. A link record carries no note content: it
// resolves to a docId and a permission, and the reader still has to pass the
// `shared_docs/{docId}` read rule above.
match /shared_links/{linkId} {
  allow get: if true;
  allow list: if isSignedIn() && resource.data.ownerId == request.auth.uid;
  allow create: if isSignedIn() && request.resource.data.ownerId == request.auth.uid;
  allow update, delete: if isSignedIn() && resource.data.ownerId == request.auth.uid;
}
```

Two helpers referenced above must exist in the ruleset. Add them next to the
existing helpers:

```js
// The shared head for the doc this rule is nested under. Note this uses the
// `docId` path variable, so it must be written inside the match block, or use
// the equivalent below with an explicit argument.
function isSharedEditor() {
  return isSignedIn() &&
    get(/databases/$(database)/documents/shared_docs/$(docId)).data.editors.hasAny([request.auth.uid]);
}

function isSharedOwner() {
  return isSignedIn() &&
    get(/databases/$(database)/documents/shared_docs/$(docId)).data.ownerId == request.auth.uid;
}
```

Note on `hasAny`: `editors` must be an **array** of uid strings on the head
document, written with `setDoc(..., { merge: true })` by the sync engine. It is
already written by `SyncEngine.writeHeadCache`. If you change the engine, change
the rules.

---

## 11. Transport behaviour

### 11.1 Push

- Take the oldest N (default 100) outbox rows for a single document.
- `create()` each operation at its `opId` path.
- `ALREADY_EXISTS` is success.
- On failure, increment the row's attempt counter and retry with exponential
  backoff: `min(maxMs, baseMs * 2^(attempt-1)) + random(0, jitterMs)`, with
  `baseMs = 1000`, `maxMs = 30000`, `jitterMs = 400`, `maxAttempts = 7`.
- `permission-denied` is **not** retried. It is surfaced as `error` with a
  message that points at these rules.

Jitter is not optional. A dozen devices that all lost connectivity at the same
instant would otherwise reconnect in lockstep against the same shard.

### 11.2 Pull

- Read from `ts >= cursor.ts`, `orderBy('ts','asc')`, page size 300.
- Filter locally on `(ts, opId) > (cursor.ts, cursor.opId)` to break ties
  correctly. Doing this in the query alone is where off-by-one bugs live.
- Drop any `opId` already in the local applied set.
- Fold the rest in canonical `(seq, dev)` order (§5).
- Advance the cursor to the newest `opId` seen.

### 11.3 Status machine

```
idle       engine constructed, nothing queued
syncing    a push or pull is in flight
offline    navigator.onLine is false, or offline mode is forced
error      the last attempt failed and will be retried with backoff
conflict   at least one document has an open ConflictReport
upToDate   outbox empty and the local view matches the server
```

`conflict` and `error` take precedence over `upToDate`. The UI reads this enum
directly; there is no "probably syncing" state.

---

## 12. Text delta compression

Used for large text fields where sending the whole string every keystroke would
be wasteful. Self-describing, so a receiver branches on one boolean.

```jsonc
// full value
{ "d": false, "v": "the whole string", "h": "1a2b3c4d5e6f7081" }

// delta
{ "d": true,  "x": { "p": 128, "s": 96, "i": "inserted text", "c": false,
                      "b": "basehash" },
                   "h": "newhash" }
```

`p` = characters shared with the base at the front. `s` = characters shared at
the back. `i` = the inserted or replaced middle. `c = true` means the delta is
actually a full replacement and `p`/`s` are meaningless. `b` is the hash of the
base the delta was computed against.

**A receiver that does not currently hold the value whose hash is `b` MUST NOT
apply the delta.** It must fall back to requesting the full value. Producing
corruption by applying a delta to the wrong base is strictly worse than sending
more bytes.

A delta is only emitted when it actually saves something: the removed base text
must exceed `max(8, len(middle) * 0.25)` characters, and the base must be at
least 24 characters long. Otherwise the full value is sent.

---

## 13. C++ port pseudocode

Sketch, in the style of the Qt implementation in
`SharedDocumentEngine.h`.

```cpp
// Fold a batch into a head. Mirrors section 5.
Head SharedDocumentEngine::fold(const Head& current, const QVector<Op>& ops)
{
    QVector<Op> sorted = ops;
    std::sort(sorted.begin(), sorted.end(), [](const Op& a, const Op& b) {
        if (a.seq != b.seq) return a.seq < b.seq;
        return a.dev < b.dev;                 // 24 hex chars, byte compare
    });

    Head head = current;
    for (const Op& op : sorted) {
        head.rev   = qMax(head.rev, op.seq);
        head.revTs = qMax(head.revTs, op.ts);

        if (op.tomb) {                        // section 5.1
            const bool wins = !head.deleted
                || stampGreater(Stamp{op.seq, op.dev}, head.deletedStamp);
            if (wins) {
                head.deleted     = true;
                head.deletedAt   = op.ts;
                head.deletedStamp = Stamp{op.seq, op.dev};
            }
            continue;
        }
        if (head.deleted) {                   // a write resurrects
            head.deleted     = false;
            head.deletedAt   = 0;
            head.deletedStamp = Stamp{};
        }

        for (const FieldOp& f : op.ops) {
            mergeField(head, f, Stamp{op.seq, op.dev});
        }
    }
    return head;
}

void SharedDocumentEngine::mergeField(Head& head, const FieldOp& inc, const Stamp& incClock)
{
    const auto it = head.fields.constFind(inc.field);
    if (it == head.fields.constEnd()) {       // absent -> take it
        head.fields.insert(inc.field, { inc.value, incClock });
        return;
    }
    const Entry& cur = *it;
    if (compareStamp(incClock, cur.clock) <= 0)
        return;                               // ours is newer, keep it

    if (inc.value.kind == Kind::Str && cur.value.kind == Kind::Str
        && !inc.deletes && !cur.value.isTomb())
    {
        ThreeWayResult r = threeWayMerge(cur.value.text, inc.value.text);  // section 6.2
        head.fields[inc.field] = Entry{ Value::text(r.merged), incClock };
        if (!r.regions.isEmpty())
            raiseConflict(head.id, inc.field, r);
        return;
    }
    head.fields[inc.field] = Entry{ inc.value, incClock };
}

int compareStamp(const Stamp& a, const Stamp& b)
{
    if (a.seq != b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.dev == b.dev) return 0;
    return a.dev < b.dev ? -1 : 1;
}

QString SharedDocumentEngine::opId(const QString& scope, const QString& doc,
                                   qint64 seq, const QString& dev)
{
    return escape(scope) + QLatin1Char('_') + escape(doc) + QLatin1Char('_')
         + QString::number(seq, 36).rightJustified(9, QLatin1Char('0'))
         + QLatin1Char('_') + escape(dev);
}
```

The critical invariants for a native port:

1. `compareStamp` is exactly `seq` then `dev` byte compare. Nothing else.
2. Sorting a batch must be by `(seq, dev)`, never by arrival order or `ts`.
3. `opId` construction must match byte-for-byte, or a retry becomes a duplicate
   operation and the document diverges.
4. The content hash must match §6.1, or every delta falls back to full values
   and every `h` verification fails.
5. Conflict markers are stored, not stripped.

---

## 14. Change log

| Version | Change |
|---|---|
| 1 | Initial format. Field-granular LWW, three-way text merge, tombstones, chunked attachments, three-way share links. |

A version bump is required for any change to: the `opId` construction, the
content hash, `compareStamp`, the conflict marker strings, or the field-value
discriminators. Adding a new document kind or a new optional field is **not** a
breaking change and does not require a bump.
