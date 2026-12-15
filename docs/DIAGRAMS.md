# SyncSpace — Diagrams (UML / ERD)

Mermaid diagrams rendered natively by GitHub. They describe the current
implementation (see `docs/DESIGN.md` for the narrative and trade-offs).

## 1. System context

```mermaid
flowchart LR
    subgraph Browser["Browser (Vercel: Next.js)"]
        UI["Workspace + Editor<br/>Tiptap, Sync Lab, Branches"]
        YJS["Yjs document<br/>+ y-indexeddb"]
        UI --- YJS
    end
    subgraph Render["Render: one Node process"]
        EXPRESS["Express REST API<br/>auth, documents, members,<br/>branches, versions, comments"]
        HOCUS["Hocuspocus sync server<br/>/collaboration (WebSocket)"]
        EXPRESS --- HOCUS
    end
    PG[("Postgres (Supabase)<br/>via Prisma")]
    Browser -->|"HTTPS + JWT Bearer"| EXPRESS
    Browser -->|"WSS + JWT handshake"| HOCUS
    EXPRESS --> PG
    HOCUS -->|"fetch / store BYTEA state"| PG
```

## 2. Entity-Relationship Diagram (ERD)

Matches `server/prisma/schema.prisma` exactly.

```mermaid
erDiagram
    USER ||--o{ DOCUMENT_MEMBER : "has role in"
    USER ||--o{ DOCUMENT : owns
    USER ||--o{ DOCUMENT_BRANCH : creates
    USER ||--o{ DOCUMENT_VERSION : authors
    USER ||--o{ DOCUMENT_COMMENT : writes
    DOCUMENT ||--o{ DOCUMENT_MEMBER : members
    DOCUMENT ||--o{ DOCUMENT_BRANCH : branches
    DOCUMENT ||--o{ DOCUMENT_VERSION : versions
    DOCUMENT ||--o{ DOCUMENT_COMMENT : comments
    DOCUMENT ||--o{ AUDIT_LOG : "events (by document id text)"

    USER {
        uuid id PK
        string username UK "nullable, demo users"
        string email UK "nullable"
        string display_name
        string password_hash "nullable, scrypt"
        datetime created_at
    }
    DOCUMENT {
        string id PK "text: uuid or syncspace-demo"
        string title
        uuid owner_id FK
        datetime created_at
    }
    DOCUMENT_MEMBER {
        string document_id FK
        uuid user_id FK
        string role "OWNER EDITOR COMMENTER VIEWER"
    }
    COLLABORATIVE_DOCUMENT {
        string document_name PK "doc id or docId:branch:uuid"
        bytes state "Yjs state BYTEA"
        datetime updated_at
    }
    DOCUMENT_BRANCH {
        uuid id PK
        string document_id FK
        string name
        string document_name UK
        bytes snapshot "parent Yjs state at creation"
        json base_content "baseline paragraph texts"
        uuid created_by FK
    }
    DOCUMENT_VERSION {
        uuid id PK
        string document_id FK
        uuid author_id FK
        bytes snapshot "full Yjs state copy"
        string reason "manual|branch_merge|before_restore|restored"
    }
    DOCUMENT_COMMENT {
        uuid id PK
        string document_id FK
        uuid author_id FK
        string body
        string anchor_text "paragraph snapshot, nullable"
        json mentions "member user ids"
        bool resolved
    }
    AUDIT_LOG {
        uuid id PK
        string document_id "nullable, plain text (no FK)"
        uuid user_id "nullable actor"
        string event
        string description "nullable, no document text"
        bool visible "user activity vs technical-only"
        datetime created_at
    }
```

Notes:

- `COLLABORATIVE_DOCUMENT` is keyed by **document name**, so branches are just more rows (`<docId>:branch:<uuid>`) — branch editors connect to their own name and inherit parent roles on the server.
- `AUDIT_LOG.document_id` is deliberately a plain text column (no FK): audit rows survive document deletion, and branch sync events can be recorded against the branch name.

## 3. Component / class diagram

```mermaid
classDiagram
    class BrowserEditor {
        +Y.Doc document
        +IndexeddbPersistence persistence
        +HocuspocusProvider provider
        +onAuthenticated(scope)
        +recoverPermission(outcome)
    }
    class BranchCompare {
        +recoverBranchDocument(outcome)
        +compareParagraphs()
        +mergeSelected()
    }
    class PrivateRecovery {
        +savePrivateRecoveryCopy()
        +readPrivateRecoveryCopy()
        +clearSharedLocalDocument()
    }
    class ExpressApp {
        +requireAuth middleware
        +requireRole middleware
        +rateLimit
        +errorHandler
    }
    class DocumentsController {
        +list/create/delete documents
        +updateDocumentMember() PATCH
        +listDocumentAudit()
        +createDocumentBranch/recordBranchMerge()
    }
    class HocuspocusServer {
        +onAuthenticate(token, documentName)
        +onChange() grouped edit activity
        +closeConnections(documentName)
    }
    class DatabaseExtension {
        +fetch()
        +store()
    }
    class Postgres {
        +users / documents / members
        +collaborative_documents BYTEA
        +branches / versions / comments / audit_log
    }

    BrowserEditor --> PrivateRecovery : offline recovery
    BranchCompare --> PrivateRecovery : branch recovery
    BrowserEditor --> HocuspocusServer : WSS /collaboration
    BrowserEditor --> ExpressApp : HTTPS REST
    ExpressApp --> DocumentsController
    DocumentsController --> HocuspocusServer : close on role change
    HocuspocusServer --> DatabaseExtension
    DatabaseExtension --> Postgres
    DocumentsController --> Postgres
```

## 4. Sequence: live sync + permission check on connect

```mermaid
sequenceDiagram
    participant A as Browser A - editor
    participant S as Hocuspocus (in Express process)
    participant DB as Postgres
    participant B as Browser B

    A->>S: WebSocket connect + JWT (handshake)
    S->>S: verify JWT signature
    S->>DB: look up role for (user, document/branch parent)
    alt not a member
        S-->>A: reject + audit_log sync_connection_rejected
    else viewer/commenter
        S-->>A: authenticated readOnly=true + audit connect
    else owner/editor
        S-->>A: authenticated writable + audit connect
    end
    S->>DB: fetch Yjs BYTEA state
    S-->>A: initial sync
    A->>S: Yjs update (typing)
    S->>DB: store debounced BYTEA (Database extension)
    S-->>B: broadcast update
    Note over S: onChange writes grouped edit activity (1/user/doc/5min)
```

## 5. Sequence: demoted while offline → private-copy recovery

```mermaid
sequenceDiagram
    participant U as User - branch editor
    participant IDB as Browser IndexedDB
    participant S as Sync server
    participant DB as Postgres

    U->>U: go offline, type edits (marked unsynced + persisted marker)
    Owner->>DB: PATCH role editor -> viewer (audit row)
    Owner->>S: closeConnections(doc + branches)
    U->>S: reconnect
    S->>DB: role lookup = VIEWER
    S-->>U: authenticated scope=readonly
    U->>U: shouldRecoverOnReadOnly(scope, hasOfflineEdits) = true
    U->>IDB: savePrivateRecoveryCopy (separate DB, verify by reopening)
    IDB-->>U: copy confirmed
    U->>IDB: only now clear shared local doc + mark recovery complete
    U->>S: reload fresh doc (server version, read-only)
    U-->>U: show notice + Download private copy
    Note over S,DB: refused edits never reach stored BYTEA (verified by tests)
```

## 6. Sequence: branch create → compare → merge

```mermaid
sequenceDiagram
    participant U as Editor user
    participant API as Express API
    participant DB as Postgres
    participant M as Main doc clients

    U->>API: POST /documents/:id/branches {name, content[], state}
    API->>API: requireRole OWNER|EDITOR
    API->>DB: create branch row (snapshot + baseline paragraphs)
    API->>DB: create collaborative_documents row "<doc>:branch:<uuid>" = snapshot
    U->>U: edit branch as its own Yjs doc (live sync to branch room)
    U->>U: compareParagraphs(baseline, mainNow, branchNow) positional
    Note over U: conflict = both sides changed same index; never auto-selected
    U->>M: append selected paragraphs via main editor (client Yjs write)
    U->>API: POST .../branches/:branchId/merge {mergedSections, conflictSections}
    API->>DB: audit rows (visible) + capture version snapshot (branch_merge)
```
