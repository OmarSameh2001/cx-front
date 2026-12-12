'use client'

import { LanguageSwitch } from "@/components/language-switch/language-switch";
import { useAuth } from "@/app/_providers/auth-provider";
import { PasswordService } from "@/services/password/password";
import { HttpError } from "@/services/http";
import { AuthValidator, ValidationKey } from "@/utils/validator/auth";
import { showErrorToast, showSuccessToast } from "@/utils/toaster/toaster";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

const passwordService = new PasswordService();

const INPUT =
    "block w-full rounded-md bg-background border border-input px-3 py-1.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-2 focus:-outline-offset-2 focus:outline-primary sm:text-sm/6";

export default function ResetPasswordPage() {
    // useSearchParams needs a Suspense boundary when the page is prerendered
    return (
        <Suspense fallback={null}>
            <ResetPasswordForm />
        </Suspense>
    );
}

function ResetPasswordForm() {
    const t = useTranslations("auth");
    const tv = useTranslations("validation");
    const tc = useTranslations("common");
    const router = useRouter();
    const { clearAuth } = useAuth();
    // the emailed link: /reset-password?token=...
    const token = useSearchParams().get("token");
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [passwordError, setPasswordError] = useState<ValidationKey | undefined>();
    const [mismatch, setMismatch] = useState(false);
    const [serverError, setServerError] = useState<string | undefined>();
    const [submitting, setSubmitting] = useState(false);

    async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (submitting || !token) return;
        const err = AuthValidator.password(password);
        const differ = password !== confirm;
        setPasswordError(err);
        setMismatch(!err && differ);
        setServerError(undefined);
        if (err || differ) return;
        setSubmitting(true);
        try {
            await passwordService.reset(token, password);
            // every session ended with the reset, this browser's included
            clearAuth();
            showSuccessToast(t('reset.done'));
            router.replace('/login');
        } catch (error) {
            const message = error instanceof HttpError
                ? (error.status === 429 ? t('reset.tooMany') : error.message)
                : tc('unknownError');
            setServerError(message);
            showErrorToast(message);
            // only on failure: on success the page leaves
            setSubmitting(false);
        }
    }

    return (
        <div className="flex min-h-full min-w-6/12 flex-col justify-center">
            <div className="border-b border-border pb-8">
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <h2 className="text-base/7 font-semibold text-foreground">{t('reset.title')}</h2>
                        <p className="mt-1 text-sm/6 text-muted-foreground">
                            {token ? t('reset.subtitle') : t('reset.missingToken')}
                        </p>
                    </div>
                    <LanguageSwitch compact />
                </div>

                {token && (
                    <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-6">
                        <div className="sm:w-2/3">
                            <label htmlFor="new-password" className="block text-sm/6 font-medium text-foreground">
                                {t('reset.newPassword')}
                            </label>
                            <div className="mt-2">
                                <input
                                    id="new-password"
                                    name="new-password"
                                    type="password"
                                    autoComplete="new-password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    className={INPUT}
                                />
                            </div>
                            {passwordError && <p className="mt-1 text-sm text-destructive">{tv(passwordError)}</p>}
                        </div>
                        <div className="sm:w-2/3">
                            <label htmlFor="confirm-password" className="block text-sm/6 font-medium text-foreground">
                                {t('reset.confirm')}
                            </label>
                            <div className="mt-2">
                                <input
                                    id="confirm-password"
                                    name="confirm-password"
                                    type="password"
                                    autoComplete="new-password"
                                    value={confirm}
                                    onChange={(e) => setConfirm(e.target.value)}
                                    className={INPUT}
                                />
                            </div>
                            {mismatch && <p className="mt-1 text-sm text-destructive">{t('reset.mismatch')}</p>}
                        </div>

                        {serverError && (
                            <p role="alert" className="text-sm text-destructive">{serverError}</p>
                        )}

                        <button
                            type="submit"
                            disabled={submitting}
                            aria-busy={submitting}
                            className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-70"
                        >
                            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                            {submitting ? t('reset.saving') : t('reset.submit')}
                        </button>
                    </form>
                )}
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-4">
                {(!token || serverError) && (
                    <Link href="/forgot-password" className="rounded-md px-2 py-1 text-sm font-medium text-primary transition-colors hover:bg-accent">
                        {t('reset.requestNew')}
                    </Link>
                )}
                <Link href="/login" className="rounded-md px-2 py-1 text-sm font-medium text-primary transition-colors hover:bg-accent">
                    {t('reset.back')}
                </Link>
            </div>
        </div>
    );
}
