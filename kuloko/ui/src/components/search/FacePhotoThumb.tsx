"use client";

/**
 * WP-F1F — the face photo a search was made with, shown small in its
 * question. The caller's own file, from this screen's memory: a local blob:
 * URL, revoked when the thumbnail goes. Nothing is fetched or kept.
 */

import { useEffect, useState } from "react";

import { evidenceImageGuards } from "@/components/media/EvidenceImage";

export function FacePhotoThumb({ photo, alt }: { photo: File; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(photo);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [photo]);
  if (!url) return null;
  return <img className="k-face-probe" src={url} alt={alt} {...evidenceImageGuards} />;
}
