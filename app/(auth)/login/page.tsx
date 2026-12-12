'use client'

import { useAuth } from "@/app/_providers/auth-provider";
import { SSOButtons } from "@/components/auth/sso-buttons";
import { LanguageSwitch } from "@/components/language-switch/language-switch";
import { SSO_LOGIN_ERRORS } from "@/dto/auth/sso";
import { adoptAccountLocale } from "@/i18n/client";
import { AuthService } from "@/services/auth/auth";
import { HttpError } from "@/services/http";
import { AuthValidator, ValidationKey } from "@/utils/validator/auth";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";

const authService = new AuthService();

export default function LoginForm() {
    const t = useTranslations("auth");
    const tv = useTranslations("validation");
    const router = useRouter();
    const { setAuth } = useAuth();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [emailError, setEmailError] = useState<ValidationKey | undefined>();
    const [passwordError, setPasswordError] = useState<ValidationKey | undefined>();
    const [serverError, setServerError] = useState<string | undefined>();
    const [submitting, setSubmitting] = useState(false);

    // coming back from Google / Microsoft with an error (?sso_error=...)
    const ssoCode = useSearchParams().get("sso_error");
    const ssoError = ssoCode
        ? t(`ssoError.${((SSO_LOGIN_ERRORS as readonly string[]).includes(ssoCode) ? ssoCode : "failed") as (typeof SSO_LOGIN_ERRORS)[number]}`)
        : undefined;
    const shownError = serverError ?? ssoError;

    async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
        e.preventDefault();

        const eErr = AuthValidator.email(email);
        const pErr = AuthValidator.password(password);
        setEmailError(eErr);
        setPasswordError(pErr);

        if (eErr || pErr) showErrorToast(t('fixInputs'));
        if (eErr || pErr) return;

        if (submitting) return;
        setServerError(undefined);
        setSubmitting(true);

        try {
            const response = await authService.employeeLogin(email, password);
            const { permissions, ...user } = response.user;
            const permissionsMap = Object.fromEntries(permissions.map(p => [p, true])) as Record<string, true>;
            showSuccessToast(t('welcomeBack'))
            setAuth(permissionsMap, user);
            if (adoptAccountLocale(response.user.locale)) router.refresh();
        } catch (err) {
            const message = err instanceof HttpError && err.status === 429 ? t('tooManyAttempts') : t('invalidCredentials');
            showErrorToast(message)
            setServerError(message);
            // only on failure: on success the page leaves, and a re-enabled
            // button would invite a second sign-in meanwhile
            setSubmitting(false);
        }
    }

    return (
        <div className="flex min-h-full min-w-6/12 flex-col justify-center">
            <form onSubmit={handleSubmit}>
                <div className="space-y-12">
                    <div className="border-b border-border pb-12">
                        <div className="flex items-start justify-between gap-4">
                            <div>
                                <h2 className="text-base/7 font-semibold text-foreground">{t('welcome')}</h2>
                                <p className="mt-1 text-sm/6 text-muted-foreground">{t('enterCredentials')}</p>
                            </div>
                            <LanguageSwitch compact />
                        </div>

                        <div className="mt-10 grid grid-cols-1 gap-x-6 gap-y-8 sm:grid-cols-6">

                            <div className="sm:col-span-4">
                                <label htmlFor="email" className="block text-sm/6 font-medium text-foreground">
                                    {t('emailLabel')}
                                </label>
                                <div className="mt-2">
                                    <input
                                        id="email"
                                        name="email"
                                        type="email"
                                        dir="ltr"
                                        autoComplete="email"
                                        onChange={(e) => setEmail(e.target.value)}
                                        value={email}
                                        className="block w-full rounded-md bg-background border border-input px-3 py-1.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-2 focus:-outline-offset-2 focus:outline-primary sm:text-sm/6"
                                    />
                                </div>
                                {emailError && (
                                    <p className="mt-1 text-sm text-destructive">{tv(emailError)}</p>
                                )}
                            </div>

                            <div className="col-span-4">
                                <label htmlFor="password" className="block text-sm/6 font-medium text-foreground">
                                    {t('passwordLabel')}
                                </label>
                                <div className="mt-2">
                                    <input
                                        id="password"
                                        name="password"
                                        type="password"
                                        autoComplete="current-password"
                                        onChange={(e) => setPassword(e.target.value)}
                                        value={password}
                                        className="block w-full rounded-md bg-background border border-input px-3 py-1.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-2 focus:-outline-offset-2 focus:outline-primary sm:text-sm/6"
                                    />
                                </div>
                                {passwordError && (
                                    <p className="mt-1 text-sm text-destructive">{tv(passwordError)}</p>
                                )}
                                <div className="mt-2">
                                    <Link
                                        href="/forgot-password"
                                        className="-ms-2 inline-block rounded-md px-2 py-1 text-sm font-medium text-primary transition-colors hover:bg-accent"
                                    >
                                        {t('forgotLink')}
                                    </Link>
                                </div>
                            </div>

                        </div>

                        {shownError && (
                            <p role="alert" className="mt-4 text-sm text-destructive">{shownError}</p>
                        )}
                    </div>
                </div>

                <div className="mt-6 flex items-center justify-end gap-x-6 border-b border-border pb-6">
                    <button
                        type="submit"
                        disabled={submitting}
                        aria-busy={submitting}
                        className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-70"
                    >
                        {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {submitting ? t('signingIn') : t('login')}
                    </button>
                </div>

                <SSOButtons />
            </form>
        </div>
    );
}
