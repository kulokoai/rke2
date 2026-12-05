"""Re-detect photos stored under the original faces collection.

Dry-run unless --apply. Refuses when the destination collection is faces,
because that would read and write the same Qdrant collection.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
from pathlib import Path
from uuid import UUID

from .config import get_settings
from .faces import image_file, index_image, sniff_face_image
from .retrieval import get_retrieval_client

LEGACY_COLLECTION = "faces"


def source_images(points: list[dict]) -> list[dict]:
    """Validate all source metadata before writes; never guess access labels."""
    images: dict[str, dict] = {}
    for point in points:
        p = point.get("payload") or {}
        image_id = str(UUID(p["image_id"]))
        rank = p["classification_rank"]
        if isinstance(rank, bool) or not isinstance(rank, int) or rank < 0:
            raise ValueError("invalid classification rank")
        code = p["classification_code"]
        if not isinstance(code, str) or not code.strip():
            raise ValueError("missing classification code")
        compartment = p.get("compartment_id")
        if compartment is not None:
            compartment = str(UUID(compartment))
        name = p["image_name"]
        if Path(name).stem != image_id:
            raise ValueError("image ID does not match stored filename")
        digest = p["sha256"]
        if not isinstance(digest, str) or len(digest) != 64:
            raise ValueError("missing source checksum")
        item = {
            "image_id": image_id, "image_name": name, "sha256": digest,
            "filename": p["source"],
            "classification": {
                "code": code, "rank": rank,
                "display_label": p.get("classification_label") or code,
            },
            "compartment_id": compartment,
        }
        # WP-V5: a face from a video keeps what marks it as one, and its time.
        if p.get("media_kind") == "video":
            item["video"] = {"media_kind": "video", "offset_s": p.get("offset_s")}
        previous = images.setdefault(image_id, item)
        if previous != item:
            raise ValueError(f"inconsistent source metadata for {image_id}")
    return list(images.values())


async def _collection_size(name: str) -> int:
    s = get_settings()
    resp = await get_retrieval_client().get(f"{s.qdrant_url}/collections/{name}")
    resp.raise_for_status()
    return int(resp.json()["result"]["config"]["params"]["vectors"]["size"])


async def run(apply: bool) -> dict:
    s = get_settings()
    if await _collection_size(s.face_collection) != s.face_embed_dim:
        raise ValueError("destination recognition collection has the wrong dimension")
    if await _collection_size(s.face_description_collection) != s.face_text_dim:
        raise ValueError("destination description collection has the wrong dimension")
    if s.face_collection == LEGACY_COLLECTION:
        raise ValueError("reindex destination is the source collection")
    points = []
    offset = None
    while True:
        body = {"limit": 256, "with_payload": True, "with_vector": False}
        if offset is not None:
            body["offset"] = offset
        resp = await get_retrieval_client().post(
            f"{s.qdrant_url}/collections/{LEGACY_COLLECTION}/points/scroll", json=body,
        )
        resp.raise_for_status()
        result = resp.json()["result"]
        points.extend(result["points"])
        offset = result.get("next_page_offset")
        if offset is None:
            break
    images = source_images(points)
    # Preflight every photo before the first write. Legacy paths are never written.
    for item in images:
        path = image_file(Path(s.face_store_dir), item["image_name"])
        if path is None or not path.is_file():
            raise ValueError(f"missing/unsafe source image: {item['image_id']}")
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != item["sha256"]:
            raise ValueError(f"source checksum mismatch: {item['image_id']}")
        if not sniff_face_image(raw):
            raise ValueError(f"unsupported source image: {item['image_id']}")
    if not apply:
        return {"dry_run": True, "images": len(images)}
    from .audit import audit

    completed = 0
    for item in images:
        path = image_file(Path(s.face_store_dir), item["image_name"])
        raw = path.read_bytes()
        # Recheck after preflight in case a source file changed meanwhile.
        if hashlib.sha256(raw).hexdigest() != item["sha256"]:
            raise ValueError(f"source changed: {item['image_id']}")
        result = await index_image(
            raw, filename=item["filename"], content_type=sniff_face_image(raw),
            classification=item["classification"], compartment_id=item["compartment_id"],
            reindex_source_id=item["image_id"],
            subject_from_filename="video" not in item,
            extra_payload=item.get("video"),
        )
        await audit(
            "face.reindex", target_type="face", target_id=result["image_id"],
            detail={"legacy_image_id": item["image_id"], "faces": len(result["faces"])},
        )
        completed += 1
    return {"dry_run": False, "images": completed}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write the new SFace index")
    args = parser.parse_args()
    print(json.dumps(asyncio.run(run(args.apply))))


if __name__ == "__main__":
    main()
