'use client'
import { KeyRound, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { SSOProvider } from "@/dto/auth/sso";
import { AuthService } from "@/services/auth/auth";
import { GoogleIcon } from "./company/google";
import { MicrosoftIcon } from "./company/microsoft";

const authService = new AuthService();

const ICONS: Record<string, React.ReactNode> = {
    google: <GoogleIcon />,
    microsoft: <MicrosoftIcon />,
};

export function ProviderIcon({ name }: { name: string }) {
    return <>{ICONS[name] ?? <KeyRound className="h-4 w-4" aria-hidden="true" />}</>;
}

// One button per sign-in provider the API has switched on (none: nothing
// is shown). Each is a plain link: the browser goes to the API, which sends
// it on to the provider and back.
export function SSOButtons({ next = "/" }: { next?: string }) {
    const t = useTranslations("auth");
    const [providers, setProviders] = useState<SSOProvider[]>([]);
    // the one clicked: the browser is on its way to the provider, which can
    // take a moment, so say so and don't start a second one
    const [opening, setOpening] = useState<string | null>(null);

    // Back from the provider can restore this page as it was left: usable again
    useEffect(() => {
        const reset = (e: PageTransitionEvent) => { if (e.persisted) setOpening(null); };
        window.addEventListener("pageshow", reset);
        return () => window.removeEventListener("pageshow", reset);
    }, []);

    useEffect(() => {
        authService.ssoProviders().then((r) => setProviders(r.providers)).catch(() => setProviders([]));
    }, []);

    if (providers.length === 0) return null;
    return (
        <div className="mt-6">
            <div className="relative flex items-center gap-4 mb-4">
                <div className="flex-1 border-t border-border" />
                <span className="text-sm text-muted-foreground shrink-0">{t("orContinueWith")}</span>
                <div className="flex-1 border-t border-border" />
            </div>
            <div className="flex flex-wrap items-center gap-3">
                {providers.map((p) => (
                    <a
                        key={p.name}
                        href={authService.ssoStartUrl(p.name, next)}
                        aria-label={t("continueWith", { provider: p.label })}
                        aria-busy={opening === p.name}
                        aria-disabled={opening !== null}
                        onClick={(e) => {
                            if (opening !== null) {
                                e.preventDefault();
                                return;
                            }
                            setOpening(p.name);
                        }}
                        className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-md bg-secondary px-3 py-2 text-sm font-medium text-secondary-foreground border border-border hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring transition-colors ${opening !== null ? "pointer-events-none opacity-70" : ""}`}
                    >
                        {opening === p.name
                            ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            : <ProviderIcon name={p.name} />}
                        {opening === p.name ? t("redirectingTo", { provider: p.label }) : p.label}
                    </a>
                ))}
            </div>
        </div>
    );
}
