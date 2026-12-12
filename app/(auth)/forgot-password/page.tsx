'use client'

import { LanguageSwitch } from "@/components/language-switch/language-switch";
import { PasswordService } from "@/services/password/password";
import { HttpError } from "@/services/http";
import { AuthValidator, ValidationKey } from "@/utils/validator/auth";
import { showErrorToast } from "@/utils/toaster/toaster";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";

const passwordService = new PasswordService();

export default function ForgotPasswordPage() {
    const t = useTranslations("auth");
    const tv = useTranslations("validation");
    const tc = useTranslations("common");
    const [email, setEmail] = useState('');
    const [emailError, setEmailError] = useState<ValidationKey | undefined>();
    const [submitting, setSubmitting] = useState(false);
    const [sentTo, setSentTo] = useState<string | null>(null);

    async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (submitting) return;
        const err = AuthValidator.email(email);
        setEmailError(err);
        if (err) return;
        setSubmitting(true);
        try {
            await passwordService.forgot(email.trim());
            setSentTo(email.trim());
        } catch (error) {
            showErrorToast(error instanceof HttpError && error.status === 429 ? t('forgot.tooMany') : tc('unknownError'));
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div className="flex min-h-full min-w-6/12 flex-col justify-center">
            <div className="border-b border-border pb-8">
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <h2 className="text-base/7 font-semibold text-foreground">
                            {sentTo ? t('forgot.sentTitle') : t('forgot.title')}
                        </h2>
                        <p className="mt-1 text-sm/6 text-muted-foreground" role={sentTo ? "status" : undefined}>
                            {sentTo ? t('forgot.sent', { email: sentTo }) : t('forgot.subtitle')}
                        </p>
                    </div>
                    <LanguageSwitch compact />
                </div>

                {!sentTo && (
                    <form onSubmit={handleSubmit} noValidate className="mt-8 space-y-6">
                        <div className="sm:w-2/3">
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
                            {emailError && <p className="mt-1 text-sm text-destructive">{tv(emailError)}</p>}
                        </div>
                        <button
                            type="submit"
                            disabled={submitting}
                            aria-busy={submitting}
                            className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-70"
                        >
                            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                            {submitting ? t('forgot.sending') : t('forgot.submit')}
                        </button>
                    </form>
                )}
            </div>

            <div className="mt-6">
                <Link href="/login" className="rounded-md px-2 py-1 text-sm font-medium text-primary transition-colors hover:bg-accent">
                    {t('forgot.back')}
                </Link>
            </div>
        </div>
    );
}
