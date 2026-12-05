"use client";

import { useEffect, useState } from "react";
import { formatMessageTime, type TimestampInput } from "@/lib/chat/timestamps";

interface MessageTimestampProps {
  createdAt?: TimestampInput;
  className?: string;
}

/**
 * Tiny muted subtext rendered below a chat bubble. Re-renders periodically so
 * the relative phrasing ("Today" boundary) stays accurate during long sessions.
 */
export function MessageTimestamp({ createdAt, className }: MessageTimestampProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  if (!createdAt) return null;
  const label = formatMessageTime(createdAt, now);
  if (!label) return null;

  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  const iso = Number.isNaN(date.getTime()) ? undefined : date.toISOString();

  return (
    <time
      className={className ? `messageTimestamp ${className}` : "messageTimestamp"}
      dateTime={iso}
      title={iso}
    >
      {label}
    </time>
  );
}
