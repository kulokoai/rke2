# Kuloko — MVP specification

**Status:** describes the product as built. Written 2026-10-28.
**Audience:** product, engineering, and a customer reviewer.
**Deployment this spec covers:** the k3s appliance (`auto/deploy.sh`, namespace `rag`).

This is the minimum product a site can run: one box, local models, cited answers over
the documents a person is allowed to see. Later plans (a second vector space for
pictures, directory login, warehouse queries, video moments) are listed at the end
so they are not read as part of this release.

---

## 1. Product

Kuloko is a sovereign records appliance for a police or public-sector team of about
one to ten concurrent users. It sits on the customer's network. People sign in
through a browser, upload documents, and ask questions. Answers are grounded in
those documents and cite them.

Nothing in the running product calls an external API. Models, embeddings, document
conversion, and the vector store all run on the box. The box can operate with no
route to the internet. Updates and model weights arrive as files the operator
loads, not as a phone-home.

The reason a customer trusts it with real material is access control, not the chat
window:

- **Clearance** is hierarchical: Unclassified, Protected A, Protected B, Protected C.
  A person sees their own level and everything below it.
- **Compartments** are need-to-know, orthogonal to clearance. The right clearance
  is not enough. The person must also cover the document's compartment.
- **No-oracle.** A refusal is indistinguishable from the thing not existing. A
  person who is not entitled sees no row, no filename, no count, no "hidden"
  marker, and no distinct error that reveals the item.

## 2. Who uses it

| Person | What they do |
|---|---|
| Officer | Asks questions, reads citations, uploads at their own clearance. |
| Records officer | Owns document governance: review dates, expiry, legal hold, purge. |
| Compartment manager | Creates compartments and grants them to groups. Membership is not the same as the right to manage them. |
| Administrator | Users, groups, permissions, model catalog, audit. |
| Operator | Installs and refreshes the box. Not a daily user of the product. |

Accounts are local. There is no directory login in this release. The only first
administrator is created by the bootstrap command, and that account must change
its password before use. There are no default credentials.

## 3. The box

One machine. One GPU. Ubuntu on the metal. Kubernetes (k3s) runs the services;
the operator's entry point is `auto/deploy.sh`, which is safe to re-run on a new
box or an existing one.

The browser talks only to the gateway. Query, document conversion, the vector
store, and the model server are internal. They are not published on the LAN.

| Piece | Role |
|---|---|
| Web UI | The product. Chat, documents, faces, prompts, agents, workflows, administration. |
| API | Sign-in, permissions, audit, upload, query. The only front door. |
| Pipeline | Turns an accepted file into text, chunks, and vectors. |
| Document conversion | Two pods, one image (`docling-serve` v1.33.0, Docling 2.127.0). The GPU pod does OCR. A share of cheap text passes can go to the CPU pod. |
| Models | Local chat, a code model, text embeddings, a CPU re-ranker, and a small vision model used for face descriptions. |
| Vector store | One Qdrant. Collections are split by clearance, not by file type. |
| Database | Users, groups, classifications, compartments, document records, audit. |
| Sessions | Opaque server-side sessions. The cookie is HttpOnly, Secure, and SameSite=Strict. |

Passwords are argon2id. TOTP is available; the secret is encrypted at rest.
The audit log is append-only. The application database role can insert and
read it, and cannot update or delete it.

## 4. What a signed-in person can do

The navigation shows a screen only when the person holds a permission for it.

**Chat.** Ask a question in ordinary language. The answer is generated on the box
from passages the person is allowed to retrieve. Each answer can cite the source
document. If the material is not in the retrieved passages, the product says it
was not found rather than inventing it. Conversation history is the person's own,
unless they hold the admin history permission.

**Documents.** Upload a file, see the register of documents they are allowed to
see, and open one. A missing entitlement looks like an empty register, not a
locked row. Supported types:

PDF, DOCX, PPTX, XLSX, TXT, MD, HTML, PNG, JPEG.

The upload is checked against the file's own header, not the extension alone.
Acceptance of the upload is a receipt. Extraction and indexing happen afterwards.

On upload the person chooses a classification at or below their clearance. If
they choose nothing, the file is stored at their own ceiling, so a forgotten
choice over-protects. Classifying below that ceiling requires an explicit
permission. An optional compartment tag requires its own permission. The default
is no compartment.

**Faces.** Search indexed photos by a pasted image or by an English description.
Results obey the same clearance and compartment rules as documents. Vectors live
in two collections in the same Qdrant: `faces` (128-d, who) and `frdescription`
(768-d, the written description). This is a search over photos already imported.
It is not identification against an external mugshot database.

**Prompts.** Personal, organisation, and system prompts, each gated by its own
permission.

**Agents and workflows.** A person who can build them can define an agent and a
workflow. Running one is a separate permission. An agent's view of compartmented
material is the overlap of the agent's grants and the person's own grants.

**Administration.** Users, groups and permissions, compartments, the model
catalog, and the audit log. Each screen has its own permission.

**Governance, hold, purge.** A records officer can set owner, department, tags,
review, and expiry; place or release a legal hold; and purge a document and its
vectors. Each action is permissioned and audited. Expiry can be excluded from
retrieval by an appliance policy. Deactivating a compartment hides its documents
from everyone, including administrators, until it is activated again.

## 5. How a document becomes searchable

1. The API accepts the file and records its classification (and compartment, if
   one was set) before the pipeline sees it.
2. The pipeline converts it to text. Scanned pages go to the GPU converter.
   Born-digital text can go to the CPU converter.
3. The text is chunked and embedded with the on-box embedding model
   (`nomic-embed-text`).
4. Points are written to the collection for that classification:

| Classification | Collection |
|---|---|
| Unclassified | `rag-unclassified` |
| Protected A | `rag-protected-a` |
| Protected B | `rag-protected-b` |
| Protected C | `rag-protected-c` |

`rag-docs` is the legacy unclassified collection. New uploads from the product
do not land there. A file placed straight into the pipeline inbox, with no
classification record, still does.

5. A query reads only the collections at or below the person's clearance, then
   drops anything in a compartment they do not cover. A CPU re-ranker
   (MS MARCO MiniLM) reorders the passages. The chat model writes the answer
   from those passages.

Re-uploading a file at a new classification removes the old vectors before the
new ones are written.

## 6. Models on the box

| Role | Model | Notes |
|---|---|---|
| Chat, default | Qwen 2.5 14B Instruct, Q4_K_M | The model a person gets unless an administrator has enabled another. |
| Chat, alternate | Mistral 7B Instruct v0.3, Q4_K_M | In the catalog, not the default. |
| Code | Qwen 2.5 Coder 14B Instruct, Q5_K_M | The code model. The short `qwen2.5-coder:14b` tag is a different quantisation and is not used. |
| Code, unused | DeepSeek Coder V2 Lite 16B | Present in the catalog and disabled. It is not deleted. |
| Embeddings | Nomic Embed Text v1.5 | Required for ingest and search. Not a choice in the chat picker. |
| Re-ranker | MS MARCO MiniLM L-12 | CPU. An administrator can turn re-ranking off. |
| Face descriptions | `qwen2.5vl:3b` | Describes a detected face. Research-licensed. Not a chat model. |

The GPU is shared. Chat, document OCR, and face recognition do not each get a
card. Context length for the chat models stays at the measured window (4096).
Raising it is what exhausts a 24 GB card, not the weights alone.

## 7. What this release does well, and where it stops

It answers questions about the prose in the documents a person may see: reports,
memos, statements, policies. It can draw on more than one of those documents and
cite them.

It does not compute over tables. A spreadsheet is stored as text, so "what was
the total" is the wrong question for this product. The same limit applies to
figures written in ordinary documents: the model can retrieve each figure and
can fail when asked to rank or add them. Comparative questions are shown, not
asserted, when an agent runs them.

Slide decks lose layout. The words are searchable; the spatial meaning of the
slide is not.

## 8. In the code, not in this MVP

**Video.** The upload path can accept `.mp4`, `.mov`, `.avi`, `.mkv`, and
`.webm`, and the document converter on the box is the release that can transcribe
a video and extract frames. The switch is off (`KULOKO_VIDEO_INGEST_ENABLED`).
Until a transcript has been proven on a live box, video is not part of the
product a customer is offered. When it is turned on, the transcript is embedded
into the same classification collection as any other document. There is no video
database. Frame search, timestamps, and playback are not built.

**Desktop companion.** A Windows app can prepare a file on the workstation and
hand the extraction to the appliance, which accepts it only when it matches the
appliance's own converter. Installer distribution, per-site address, and
certificate setup are not finished. The MVP is the appliance in the browser.

## 9. Not in this MVP

- A second Qdrant, or a shared collection that ignores clearance.
- Visual search ("yellow van") and per-frame fingerprints.
- Face identification against a mugshot set. Photo search of faces already on
  the box is in. Matching a person across cases is a separate decision and is off.
- Active Directory or any external identity provider.
- Queries over a warehouse, SQL, or live operational systems.
- Cloud APIs, telemetry, or a public model endpoint.
- Kubernetes features beyond the single box, a monitoring stack, or extra
  message brokers.
- More than one GPU, or a design target above about ten concurrent users.

## 10. MVP done means

A new or existing box comes up from `auto/deploy.sh` with no default password.
An administrator signs in, creates a user, and that user:

1. Uploads a PDF at their clearance and, if entitled, under a compartment.
2. Asks a question and receives a cited answer drawn from that file.
3. A second user below that clearance, or outside that compartment, cannot see
   the document, the citation, or a hint that it exists.
4. An administrator can read the audit row for the upload and the query.
5. The box does this with no external network calls.
