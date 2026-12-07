"use client";

import * as React from "react";
import QRCode from "qrcode";
import { Skeleton } from "@repo/ui";

export function TotpQrCode({ uri }: { uri: string }) {
  const [dataUrl, setDataUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    QRCode.toDataURL(uri, {
      width: 220,
      margin: 2,
      color: {
        dark: "#0A0A0A",
        light: "#EDEDED",
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [uri]);

  if (!dataUrl) {
    return <Skeleton className="size-48 rounded-md" />;
  }

  return (
    <div className="inline-flex rounded-md border border-border bg-[#EDEDED] p-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={dataUrl}
        alt="Authenticator QR code"
        width={184}
        height={184}
        className="size-46 rounded-sm"
      />
    </div>
  );
}
