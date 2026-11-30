"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A scannable "join this table" code for the TV. Pointing a phone camera at
 * the screen beats reading a URL off it across the room. Rendered after
 * mount (the host is only known in the browser) and loaded lazily, so the
 * QR encoder costs nothing until a TV actually shows one.
 */
export function JoinQr({
  code,
  size = 160,
  className,
}: {
  code: string;
  /** Rendered width/height in CSS pixels. */
  size?: number;
  className?: string;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [url, setUrl] = useState("");

  useEffect(() => {
    let active = true;
    const target = `${window.location.origin}/rack/room/${code}`;
    setUrl(target.replace(/^https?:\/\//, ""));
    void import("qrcode").then((QR) =>
      QR.toString(target, {
        type: "svg",
        margin: 1,
        errorCorrectionLevel: "M",
        color: { dark: "#101418", light: "#ffffff" },
      }).then((out) => {
        if (active) setSvg(out);
      }),
    );
    return () => {
      active = false;
    };
  }, [code]);

  return (
    <figure className={cn("flex flex-col items-center gap-2", className)}>
      <div
        className="overflow-hidden rounded-xl bg-white p-2 shadow-[var(--rack-shadow-lg)]"
        style={{ width: size, height: size }}
        aria-label={`QR code to join table ${code}`}
        role="img"
        // The SVG comes from the qrcode encoder, built from our own URL.
        dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
      />
      <figcaption className="text-center text-xs leading-tight text-[hsl(var(--rack-fg-muted))]">
        Scan to join
        {url && <span className="block font-semibold text-[hsl(var(--rack-fg))]">{url}</span>}
      </figcaption>
    </figure>
  );
}
