"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ClipboardList,
  LayoutDashboard,
  UserCog,
  UserLock,
  Building,
  ChevronRight,
  CheckCircle2,
  Users,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useAuth } from "./_providers/auth-provider";

function useInView(threshold = 0.15) {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { threshold }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [threshold]);

  return { ref, inView };
}

function FadeIn({
  children,
  delay = 0,
  className = "",
}: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
}) {
  const { ref, inView } = useInView();
  return (
    <div
      ref={ref}
      className={className}
      style={{
        opacity: inView ? 1 : 0,
        transform: inView ? "translateY(0)" : "translateY(28px)",
        transition: `opacity 0.65s ease ${delay}ms, transform 0.65s ease ${delay}ms`,
      }}
    >
      {children}
    </div>
  );
}

const features = [
  { key: "forms", icon: <ClipboardList className="w-5 h-5" /> },
  { key: "dashboard", icon: <LayoutDashboard className="w-5 h-5" /> },
  { key: "employees", icon: <UserCog className="w-5 h-5" /> },
  { key: "roles", icon: <UserLock className="w-5 h-5" /> },
  { key: "organisations", icon: <Building className="w-5 h-5" /> },
  { key: "submissions", icon: <Users className="w-5 h-5" /> },
] as const;

const steps = [
  { step: "01", key: "create" },
  { step: "02", key: "assign" },
  { step: "03", key: "track" },
] as const;

export default function Home() {
  const t = useTranslations("home");
  const { user, loading } = useAuth();
  const isLoggedIn = !loading && !!user?.id;

  return (
    <div className="flex-1 overflow-y-auto bg-background text-foreground">

      {/* ── Hero ── */}
      <section className="relative min-h-[80vh] flex flex-col items-center justify-center text-center px-4 py-20 overflow-hidden">
        <div
          aria-hidden
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "radial-gradient(ellipse 80% 55% at 50% -5%, hsl(var(--primary)/0.14) 0%, transparent 65%)",
          }}
        />
        <FadeIn className="flex flex-col items-center gap-6 max-w-2xl w-full mx-auto relative z-10">
          <span className="text-xs font-semibold tracking-widest uppercase text-primary border border-primary/30 bg-primary/8 px-3 py-1 rounded-full w-fit">
            {t("badge")}
          </span>
          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-tight text-foreground">
            {t("heroLine1")}<br />
            <span className="text-primary">{t("heroLine2")}</span>
          </h1>
          <p className="text-base sm:text-lg text-muted-foreground max-w-lg">
            {t("heroBody")}
          </p>

          {!loading && (
            <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto justify-center">
              {isLoggedIn ? (
                <Link
                  href="/dashboard"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary text-primary-foreground px-6 py-3 text-sm font-semibold shadow-sm hover:opacity-90 active:scale-95 transition-all"
                >
                  {t("goToDashboard")} <ChevronRight className="w-4 h-4 rtl:-scale-x-100" />
                </Link>
              ) : (
                <>
                  <Link
                    href="/login"
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary text-primary-foreground px-6 py-3 text-sm font-semibold shadow-sm hover:opacity-90 active:scale-95 transition-all"
                  >
                    {t("signIn")} <ChevronRight className="w-4 h-4 rtl:-scale-x-100" />
                  </Link>
                  <a
                    href="#features"
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card text-card-foreground px-6 py-3 text-sm font-semibold hover:bg-muted active:scale-95 transition-all"
                  >
                    {t("learnMore")}
                  </a>
                </>
              )}
            </div>
          )}
        </FadeIn>
      </section>

      {/* ── Features ── */}
      <section id="features" className="px-4 py-20 max-w-6xl mx-auto w-full">
        <FadeIn className="text-center mb-12">
          <h2 className="text-2xl sm:text-3xl font-bold text-foreground">
            {t("featuresTitle")}
          </h2>
          <p className="text-muted-foreground mt-3 text-sm sm:text-base max-w-xl mx-auto">
            {t("featuresBody")}
          </p>
        </FadeIn>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {features.map((feature, i) => (
            <FadeIn key={feature.key} delay={i * 75} className="h-full">
              <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-6 h-full hover:border-primary/40 hover:shadow-md transition-all duration-200">
                <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  {feature.icon}
                </div>
                <h3 className="font-semibold text-foreground">{t(`features.${feature.key}.title`)}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  {t(`features.${feature.key}.description`)}
                </p>
              </div>
            </FadeIn>
          ))}
        </div>
      </section>

      {/* ── How it works ── */}
      <section className="px-4 py-20 bg-muted/40 border-y border-border">
        <div className="max-w-4xl mx-auto w-full">
          <FadeIn className="text-center mb-12">
            <h2 className="text-2xl sm:text-3xl font-bold text-foreground">
              {t("howTitle")}
            </h2>
            <p className="text-muted-foreground mt-3 text-sm sm:text-base">
              {t("howBody")}
            </p>
          </FadeIn>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            {steps.map((s, i) => (
              <FadeIn key={s.step} delay={i * 100}>
                <div className="flex flex-col gap-4 p-6 rounded-xl border border-border bg-card">
                  <span className="text-4xl font-bold text-primary/25 font-mono leading-none">
                    {s.step}
                  </span>
                  <div>
                    <h3 className="font-semibold text-foreground">{t(`steps.${s.key}.title`)}</h3>
                    <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">
                      {t(`steps.${s.key}.description`)}
                    </p>
                  </div>
                </div>
              </FadeIn>
            ))}
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="px-4 py-24 text-center">
        <FadeIn className="max-w-lg mx-auto flex flex-col items-center gap-6">
          <div className="w-12 h-12 rounded-full bg-success/10 text-success flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h2 className="text-2xl sm:text-3xl font-bold text-foreground">
            {t("ctaTitle")}
          </h2>
          <p className="text-muted-foreground text-sm sm:text-base">
            {isLoggedIn ? t("ctaSignedIn") : t("ctaSignedOut")}
          </p>
          {!loading && (
            <Link
              href={isLoggedIn ? "/dashboard" : "/login"}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary text-primary-foreground px-8 py-3 text-sm font-semibold shadow-sm hover:opacity-90 active:scale-95 transition-all"
            >
              {isLoggedIn ? t("goToDashboard") : t("signIn")}{" "}
              <ChevronRight className="w-4 h-4 rtl:-scale-x-100" />
            </Link>
          )}
        </FadeIn>
      </section>
    </div>
  );
}
