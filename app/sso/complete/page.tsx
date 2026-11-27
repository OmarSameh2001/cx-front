'use client'

import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/app/_providers/auth-provider";
import { adoptAccountLocale } from "@/i18n/client";
import { AuthService } from "@/services/auth/auth";

const authService = new AuthService();

// Only a path inside the app (the API checks too): never another site.
function safeNext(value: string | null): string {
    if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
    if (value.startsWith("/login") || value.startsWith("/sso/")) return "/";
    return value;
}

// Where the API sends the browser after signing in with Google or
// Microsoft: the session cookies are already set, so read who signed in
// and go on.
export default function SSOComplete() {
    const t = useTranslations("auth");
    const router = useRouter();
    const { setAuth } = useAuth();
    const [failed, setFailed] = useState(false);
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        const next = safeNext(new URLSearchParams(window.location.search).get("next"));
        authService.session()
            .then((response) => {
                const { permissions, ...user } = response.user;
                setAuth(Object.fromEntries(permissions.map((p) => [p, true])) as Record<string, true>, user);
                adoptAccountLocale(response.user.locale);
                router.replace(next);
                router.refresh();
            })
            .catch(() => setFailed(true));
    }, [router, setAuth]);

    return (
        <div className="flex min-h-screen w-full items-center justify-center px-4">
            {failed ? (
                <div className="flex flex-col items-center gap-4 text-center">
                    <p role="alert" className="text-sm text-destructive">{t("sessionFailed")}</p>
                    <a href="/login" className="rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90">
                        {t("login")}
                    </a>
                </div>
            ) : (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {t("signingIn")}
                </p>
            )}
        </div>
    );
}
