"use client";

/**
 * Face search is part of the one search screen: words that describe a person
 * search faces beside every answer (the Faces tab), and a pasted or chosen
 * photo searches by face. The separate Faces screen is gone; an old link or
 * bookmark lands on the search. A client redirect, because the desktop app
 * reuses this page through its own next/navigation shim (no `redirect`).
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function FacesPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/");
  }, [router]);
  return null;
}
