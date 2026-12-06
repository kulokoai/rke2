"""Settings via pydantic-settings. All values come from environment variables
(injected by Compose from compose/.env — secrets never live in code or images).

Env names = KULOKO_ + upper(field name), e.g. pg_app_password ->
KULOKO_PG_APP_PASSWORD.
"""

import re
from functools import lru_cache

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="KULOKO_", extra="ignore")

    env: str = "prod"  # "dev" enables OpenAPI docs; anything else disables

    # PostgreSQL (kuloko-db service). The app connects as the non-superuser
    # kuloko_api role; the admin DSN is used only by Alembic in the one-shot
    # kuloko-api-migrate container (the API container never gets the admin
    # password).
    db_host: str = "kuloko-db"
    db_port: int = 5432
    db_name: str = "kuloko"
    db_app_user: str = "kuloko_api"
    pg_app_password: str
    db_admin_user: str = "kuloko_admin"
    pg_super_password: str | None = None

    # Redis (sessions, rate-limit counters).
    redis_host: str = "redis"
    redis_port: int = 6379
    redis_password: str

    # TOTP secret encryption at rest (consumed in WP3; key generated in .env).
    totp_enc_key: str | None = None

    # Shared secret for the Node-RED ingestion callback relay (WP6). Same
    # value the flow and rag-ui already hold (INGESTION_CALLBACK_SECRET).
    ingestion_callback_secret: str | None = None

    # Bearer token required on the published llama.cpp edge host
    # (hostname still ollama.rag.local for TLS SANs). Empty refuses every
    # edge request. In-cluster http://ollama:11434 (compat alias) /
    # http://llamacpp:11434 is unchanged. Not the gbox2_ developer key.
    ollama_edge_api_key: str = ""

    # Session policy (opaque tokens in Redis — decided architecture, not JWTs).
    session_ttl_seconds: int = 12 * 3600  # absolute lifetime
    session_idle_seconds: int = 30 * 60   # idle timeout

    # Gateway → existing Node-RED pipeline (WP5). Flows are NOT modified; we
    # call the same endpoints the UI called directly before the gate.
    node_red_url: str = "http://node-red:1880"

    # WP1a-2 — native clearance-gated retrieval (strangler move: retrieval in
    # kuloko-api; generation stays in the flow via /query-classified). Same
    # internal endpoints and model the flow itself uses.
    qdrant_url: str = "http://qdrant:6333"
    # Ollama-compat port on the llama.cpp pod (also aliased as Service ollama).
    ollama_url: str = "http://llamacpp:11434"
    sparse_embed_url: str = "http://sparse-embed:8080"
    # GGUF filename under /models (llama.cpp router model id).
    embed_model: str = "nomic-embed-text-v1.5.f16.gguf"
    retrieval_top_k: int = 30       # per-collection hybrid limit (QDRANT_TOP_K parity)
    retrieval_merged_cap: int = 150  # cross-collection merge cap (flow parity)
    # Handoff context budget in chars of chunk text. The flow's 14b path runs
    # generation at num_ctx=4096 (~3700 prompt tokens); its own 16000-char env
    # budget overflows that and Ollama then truncates the prompt — survivable
    # for single-collection queries that rarely filled it, fatal for fan-out
    # which reliably does. 12000 chars ≈ 3000 tokens keeps the whole prompt
    # inside num_ctx so the top-ranked (most relevant) chunks always survive.
    handoff_ctx_char_cap: int = 12000
    # Phase 1b re-ranker sidecar (CPU cross-encoder). The runtime on/off
    # toggle is the model_catalog row's `enabled` flag (admin > Models), not
    # an env var — these only say where the service is and how much of the
    # merged ranking gets re-scored. Pool of 60 covers the deepest observed
    # relevant-chunk rank (39) with jitter margin; measured cost ~3-5 s cold,
    # ~0.4 s cached (docs/gpu-concurrency.md).
    reranker_url: str = "http://reranker:8080"
    reranker_model_tag: str = "Xenova/ms-marco-MiniLM-L-12-v2"
    rerank_pool: int = 60
    rerank_timeout_seconds: float = 20.0
    # Selection floors, measured on the eval corpus (docs/retrieval-reranker.md):
    # confident-relevant chunks score >= 0, weak-but-real matches sit in
    # (-6, 0) and always ranked first for their query, decisive junk < -6.
    # Chunks below the floors are DROPPED, not just demoted — homogeneous
    # confident-junk padding measurably flips generation to "not found"
    # even when the relevant chunk is in the prompt (blue-file case).
    rerank_keep_floor: float = 0.0
    rerank_topup_floor: float = -6.0
    rerank_min_keep: int = 3
    # /query generate can legitimately run long (QUERY_TIMEOUT_GENERATE_MS is
    # 600s in the flow); read timeout sits just above it.
    gateway_read_timeout_seconds: float = 660.0
    gateway_connect_timeout_seconds: float = 5.0
    query_max_chars: int = 8000
    # YuNet + OpenCV SFace run on CUDA. English descriptions are inferred by
    # the local vision model on Ollama (also GPU) and embedded with embed_model
    # into the description collection. Both collections live in the existing Qdrant.
    face_url: str = "http://opencv-face:3000"
    # Original Qdrant names. SFace writes 128-d vectors into faces.
    face_collection: str = "faces"
    face_description_collection: str = "frdescription"
    face_embed_dim: int = 128
    face_text_dim: int = 768
    face_vision_model: str = "qwen3-vl:4b-instruct"
    face_store_dir: str = "/mnt/data/shared/rag-files/faces"
    # The Windows desktop installer an administrator uploaded (/install).
    installer_dir: str = "/mnt/data/shared/rag-files/installer"
    # Photos a user added to a chat search (face probe, photo + words), kept
    # so a reopened chat shows them. One folder per user; owner-only reads.
    chat_images_dir: str = "/mnt/data/shared/rag-files/chat-images"
    # Empty = a face-queue directory beside face_store_dir. The browser copies
    # photos here and returns; the API process indexes them after the browser
    # is gone.
    face_queue_dir: str = ""
    face_max_bytes: int = 20 * 1024 * 1024
    face_search_limit: int = 8
    # OpenCV's sample cosine is 0.363. On frontal booking photos that floor
    # returns different people. 0.60 is the same-person floor. A hit more
    # than face_image_score_gap below the closest face is dropped.
    face_image_min_score: float = 0.60
    face_image_score_gap: float = 0.10
    # Face blurbs share the same embedding neighborhood. 0.32 returned every
    # indexed face. 0.55 is the floor; face_text_score_gap then drops hits
    # that far below the best description.
    face_text_min_score: float = 0.55
    face_text_score_gap: float = 0.10

    # WP-PV1 — accept video uploads (.mp4 .mov .avi .mkv .webm), on the web
    # upload and Kuloko Prep alike. OFF by default: turn it on only once this
    # appliance's pipeline transcribes video (docling-serve with Whisper and
    # ffmpeg, and the flow routing video to it) — see
    # docs/WP-PV1_Video_Appliance_Steps.md. Off, video is refused as an
    # unsupported type, exactly as before.
    video_ingest_enabled: bool = False
    # WP-V5 — video moments (docs/WP-V5_VideoMoments_Kickoff.md). With video
    # ingest on, a video never goes to docling-serve: the video worker turns
    # its Docling JSON (the desktop's, verified, or the kuloko-video
    # container's) into timed text for the flow's prep sidecar.
    #   video_worker_url: the kuloko-video container, internal network only.
    #     Unreachable = a video without a verified desktop document fails
    #     with its reason (never silently dropped).
    video_worker_url: str = "http://kuloko-video:8095"
    video_worker_timeout_seconds: float = 6 * 3600.0
    video_describe_timeout_seconds: float = 300.0
    # How long one video may wait in total for a busy describer (pre-ingest
    # describes one image at a time) before it goes in with what it has.
    video_describe_wait_seconds: float = 900.0
    # The desktop's video document is read into this process to check it.
    # Larger falls back to the appliance preparing the video itself. Sized for
    # long Prep videos with many JPEG frames; keep kuloko-api's memory limit
    # above this (auto/18b-kuloko-api.yaml). The same number is published to
    # workstations as the video profile's max_document_bytes, so they shrink
    # frames to fit (test_video holds the two equal).
    video_max_extraction_bytes: int = 2 * 1024 * 1024 * 1024
    # Empty = rag-files/video-queue on the shared volume.
    video_queue_dir: str = ""
    # Faces seen in a video, indexed into the face store so a face search
    # finds the person at that moment. Approved by Mub 2026-10-30; still a
    # per-agency switch, OFF by default (Visual Media Search plan §5: an
    # agency turns it on after its own privacy impact assessment). Off, a
    # face moment is recorded as "A face is visible" and nothing biometric
    # is computed or stored.
    # 2026-11-06 (Tery): the same switch now covers images uploaded as
    # documents. Faces from either are UNKNOWN faces: they follow their
    # document and are kept apart from official mugshots (which are uploaded
    # on purpose, whatever this switch says).
    video_face_index: bool = False

    # Prep classification token lifetime (POST /api/prep/token → submit).
    # Issued before workstation Docling/Whisper; a long local video prep that
    # outruns this TTL is refused as expired. Default 15 minutes; raise via
    # auto/custom.conf (KULOKO_PREP_TOKEN_TTL_SECONDS) for long videos.
    prep_token_ttl_seconds: int = 15 * 60

    # External read-only SQL (Phase D-δ rails, minimal slice). Off until a
    # site sets KULOKO_STRUCTURED_DB_ENABLED=true and supplies the password
    # via kuloko-secrets (never via tracked custom.conf). Connects to a
    # separate Postgres — not kuloko-db.
    structured_db_enabled: bool = False
    structured_db_host: str = "127.0.0.1"
    structured_db_port: int = 5432
    structured_db_name: str = "appdb"
    structured_db_user: str = "reader"
    structured_db_password: str = ""
    structured_db_sslmode: str = "prefer"
    # Comma-separated allowlist; empty = the commerce demo default in
    # structured_db.DEFAULT_ALLOWED_TABLES.
    structured_db_allowed_tables: str = ""
    structured_db_max_rows: int = 500
    structured_db_timeout_seconds: float = 30.0
    # NL→SQL Ask — Qwen 2.5 Coder 14B (same tag as OLLAMA_CHAT_MODEL_CODE).
    structured_db_llm_model: str = "qwen2.5-coder:14b-instruct-q5_K_M"

    # Filesystem inventory catalog (second database on kuloko-db). Password from
    # kuloko-secrets KULOKO_INVENTORY_LOADER_PASSWORD — never tracked config.
    inventory_db_host: str = "kuloko-db"
    inventory_db_port: int = 5432
    inventory_db_name: str = "inventory"
    inventory_db_user: str = "inventory_loader"
    inventory_loader_password: str = ""
    inventory_db_sslmode: str = "disable"
    inventory_max_rows_per_request: int = 25_000

    # UI gap audit SYS-04 — the dashboard's service badges probe these
    # internal-network health endpoints (the same ones the compose
    # healthchecks hit). Internal only; never a LAN route (CLAUDE.md §10).
    docling_url: str = "http://docling:5001"
    pre_ingest_url: str = "http://pre-ingest:8090"
    health_probe_timeout_seconds: float = 2.0
    # SYS-29 — shown in About so a customer knows who to call. Unset = the
    # line is omitted, never a placeholder.
    support_contact: str | None = None

    @field_validator(
        "video_ingest_enabled", "video_face_index", "structured_db_enabled",
        mode="before",
    )
    @classmethod
    def _strip_bool_flag(cls, value):
        # "true " from a custom.conf line is not a boolean and crash-loops the pod.
        if isinstance(value, str):
            return value.strip()
        return value

    @model_validator(mode="after")
    def valid_face_collections(self):
        collections = (self.face_collection, self.face_description_collection)
        if (
            any(not re.fullmatch(r"[A-Za-z0-9_-]+", name) for name in collections)
            or collections[0] == collections[1]
            or self.face_embed_dim != 128
        ):
            raise ValueError("SFace requires 128-d vectors in two different collections")
        return self

    @property
    def app_dsn(self) -> str:
        return (
            f"postgresql+psycopg://{self.db_app_user}:{self.pg_app_password}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )

    @property
    def admin_dsn(self) -> str:
        if not self.pg_super_password:
            raise RuntimeError("KULOKO_PG_SUPER_PASSWORD not set (migrate container only)")
        return (
            f"postgresql+psycopg://{self.db_admin_user}:{self.pg_super_password}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )

    @property
    def redis_url(self) -> str:
        return f"redis://:{self.redis_password}@{self.redis_host}:{self.redis_port}/0"


@lru_cache
def get_settings() -> Settings:
    return Settings()
