import { useEffect, useState } from "react";
import { request } from "../api/client";

/** Loads an authenticated image (the API requires the Authorization header, which <img src> cannot send). */
export function EventSnapshot({ eventId, className, alt }: { eventId: number; className?: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    request<Response>(`/api/events/${eventId}/snapshot`, { raw: true })
      .then((r) => r.blob())
      .then((b) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(b);
        setUrl(objectUrl);
      })
      .catch(() => setUrl(null));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [eventId]);
  if (!url) return <div className={`${className ?? ""} bg-surface-3`} aria-hidden />;
  return <img src={url} alt={alt} className={className} loading="lazy" />;
}
