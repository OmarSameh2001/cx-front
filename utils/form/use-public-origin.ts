"use client";

import { useEffect, useState } from "react";

import { CustomDomainService } from "@/services/domain/custom-domains";

// Where public form links point (T2.10.17): the organisation's first verified
// domain, else this site. Asked once per page load and shared.
let asked: Promise<string | null> | null = null;

function verifiedOrigin(): Promise<string | null> {
  asked ??= new CustomDomainService()
    .list()
    .then((domains) => {
      const domain = domains.find((d) => d.status === "verified");
      return domain ? `https://${domain.hostname}` : null;
    })
    .catch(() => {
      asked = null; // a failure falls back to this site and asks again next time
      return null;
    });
  return asked;
}

/** The origin for public form links: a verified custom domain or this site's. */
export function usePublicOrigin(): string | null {
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void verifiedOrigin().then((o) => {
      if (live) setOrigin(o ?? window.location.origin);
    });
    return () => {
      live = false;
    };
  }, []);
  return origin;
}
