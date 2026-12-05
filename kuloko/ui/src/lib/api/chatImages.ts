/**
 * A photo the user added to a search (face probe, photo + words), kept on the
 * appliance so a reopened chat shows it in the question, as it was first
 * shown. Read back only through chatImageUrl — owner-only on the appliance;
 * anyone else gets the same 404 as a missing photo (D4). Displayed through the
 * shared evidence loader, so every view is a fresh, authorized fetch.
 */

import { cp } from "@/lib/api/controlPlane";

export async function uploadChatImage(photo: File): Promise<string> {
  const form = new FormData();
  form.append("file", photo, photo.name || "photo.png");
  const res = await cp<{ id: string }>("/api/conversations/images", { method: "POST", rawBody: form });
  return res.id;
}

export function chatImageUrl(id: string): string {
  return `/api/conversations/images/${encodeURIComponent(id)}`;
}
