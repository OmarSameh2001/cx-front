"use client"
import { Activity, Building, ChartColumn, ClipboardList, Database, Form, History, Inbox, LayoutDashboard, Loader2, LogOut, UserCog, UserLock, UserRound, UserRoundCheck, UserStar, Workflow } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Messages } from "@/i18n/messages";
import { AuthService } from "@/services/auth/auth";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/app/_providers/auth-provider";
import { useNavigationGuard } from "@/app/_providers/navigation-guard-provider";
import { useState } from "react";
import { showConfirmToast, showWarningToast } from "@/utils/toaster/toaster";
import { ThemeToggle } from "../../theme-toggle/theme";
import { NotificationBell } from "../../notifications/bell";
import { LanguageSwitch } from "../../language-switch/language-switch";

type icon = React.ReactNode;
type Label = keyof Messages["navigation"];
type NavItem =
    // platformOnly: for platform admins, who have no permission of that name
    // anyOf: whole permission names, where holding some other action isn't enough
    | { label: Label; href: string; children?: never; icon?: icon; permission: string; platformOnly?: boolean; anyOf?: string[] }
    | { label: Label; href?: never; permission?: string; children: { label: Label; href: string; icon?: icon }[]; icon?: icon };

const navItems: NavItem[] = [
    {
        label: "assignedForms",
        icon: <LayoutDashboard />,
        href: "/dashboard",
        permission: "",
    },
    {
        label: "mySubmissions",
        icon: <ClipboardList />,
        href: "/submissions/mine",
        permission: "",
    },
    {
        // approvals and tasks waiting for me: everyone has an inbox
        label: "tasks",
        icon: <Inbox />,
        href: "/tasks",
        permission: "",
    },
    {
        label: "form",
        icon: <Form />,
        href: "/form",
        permission: "forms",
    },
    {
        label: "visualisation",
        icon: <ChartColumn />,
        href: "/visualisation",
        permission: "dashboards",
    },
    {
        label: "workflow",
        icon: <Workflow />,
        href: "/workflow",
        permission: "workflows",
    },
    {
        label: "dataTables",
        icon: <Database />,
        href: "/data",
        permission: "",
        anyOf: ["data_tables:read", "data_tables:update"],
    },
    { label: "organisation", permission: "organisations", href: "/organisation", icon: <Building /> },
    { label: "customers", permission: "customers", href: "/customers", icon: <UserStar /> },
    { label: "employees", permission: "employees", href: "/employees", icon: <UserCog /> },
    { label: "roles", permission: "roles", href: "/roles", icon: <UserLock /> },
    { label: "audit", permission: "audit", href: "/audit", icon: <History /> },
    { label: "health", permission: "", platformOnly: true, href: "/health", icon: <Activity /> },
];

const authService = new AuthService();

export default function SideBar() {
    const t = useTranslations("navigation");
    const { permissions, isAdmin, user, loading, clearAuth } = useAuth();
    const { isGuarded } = useNavigationGuard();
    const pathname = usePathname();

    const hasPermission = (permission: string) =>
        isAdmin || Object.keys(permissions).some(k => k.startsWith(permission + ':'));

    const [loggingOut, setLoggingOut] = useState(false);

    function handleLogout() {
        if (isGuarded) {
            showWarningToast(t("examInProgress"));
            return;
        }
        if (loggingOut) return;
        showConfirmToast({
            title: t("logoutConfirmTitle"),
            message: t("logoutConfirmBody"),
            confirmText: t("logout"),
            onConfirm: async () => {
                setLoggingOut(true);
                try {
                    await authService.logout();
                } catch {
                    // the session ends here either way: the cookies are
                    // the server's to clear, the saved user is ours
                } finally {
                    clearAuth();
                    setLoggingOut(false);
                }
            },
        });
    }


    // respondents of a public form get the form alone
    // and so does a kiosk tablet (T2.10.18)
    if (pathname.startsWith("/public/") || pathname === "/kiosk") return null;
    // a print page is a sheet of paper (T2.10.22)
    if (pathname.endsWith("/print") || pathname.startsWith("/visualisation/print/")) return null;

    return (
        // z-40: sticky makes the sidebar its own stacking layer, so the bell's
        // dropdown only shows above the page if the sidebar is; dialogs (z-50)
        // still cover it
        <div className="sticky top-[var(--subscription-banner-h,0px)] z-40 flex h-[calc(100vh-var(--subscription-banner-h,0px))] flex-col justify-between border-e border-border bg-background text-foreground max-w-xs print:hidden">
            <div className="px-1 sm:px-4 py-3 sm:py-6 flex flex-col justify-center items-center">
                <Link href="/" className="flex flex-col sm:flex-row h-10 sm:w-32 gap-2 justify-center items-center rounded-lg bg-background/500 text-xs text-foreground transition-colors hover:bg-accent">
                    <UserRound />
                    <span className="font-bold hidden sm:inline">{t("appName")}</span>
                    <span className="font-bold inline sm:hidden">{t("appShort")}</span>
                </Link>
                <ThemeToggle />
                <LanguageSwitch />
                {!loading && user?.id && (
                    <div className="mt-3">
                        <NotificationBell />
                    </div>
                )}

                {!loading && user?.id && (<ul className="mt-6 space-y-1">
                    {/* "#" items are modules not built yet (T0.3.2): hidden until their milestone ships */}
                    {navItems.filter(item => item.href !== '#' && (!("platformOnly" in item && item.platformOnly) || user.is_platform_admin) && (!item.permission || hasPermission(item.permission)) && (!("anyOf" in item && item.anyOf) || isAdmin || item.anyOf.some((name) => name in permissions))).map((item) =>
                        item.children ? (
                            <li key={item.label}>
                                <details className="group [&_summary::-webkit-details-marker]:hidden">
                                    <summary className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-2 transition-colors hover:bg-accent">
                                        <span className="text-sm font-medium flex items-center gap-2">{item.icon}
                                            <span className="hidden sm:inline">{t(item.label)}</span></span>
                                        <span className="shrink-0 transition duration-300 group-open:-rotate-180">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="size-5" viewBox="0 0 20 20" fill="currentColor">
                                                <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                                            </svg>
                                        </span>
                                    </summary>
                                    <ul className="space-y-1 px-2">
                                        {item.children.map((child) => (
                                            <li key={child.label}>
                                                <Link
                                                    href={child.href}
                                                    className="block rounded-lg px-6 py-2 text-sm font-medium transition-colors hover:bg-accent"
                                                >
                                                    {t(child.label)}
                                                </Link>
                                            </li>
                                        ))}
                                    </ul>
                                </details>
                            </li>
                        ) : (
                            <li key={item.label}>
                                <Link
                                    href={item.href}
                                    title={t(item.label)}
                                    className="block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2 transition-colors hover:bg-accent"
                                >
                                    {item.icon} <span className="hidden sm:inline">{t(item.label)}</span>
                                </Link>
                            </li>
                        )
                    )}
                </ul>)}
                {!loading && user?.id && (
                    <div className="px-1 sm:px-4 py-3 sm:py-6 border-t border-border">
                        <ul className="space-y-1">
                            <li>
                                <button
                                    onClick={handleLogout}
                                    disabled={loggingOut}
                                    aria-busy={loggingOut}
                                    className="w-full cursor-pointer rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2 text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-70"
                                >
                                    {loggingOut
                                        ? <Loader2 className="animate-spin" aria-hidden="true" />
                                        : <LogOut className="rtl:-scale-x-100" />}
                                    <span className="hidden sm:inline">{loggingOut ? t("loggingOut") : t("logout")}</span>
                                </button>
                            </li>
                        </ul>
                    </div>
                )}
                {!loading && !user?.id && (
                    <div className="px-1 sm:px-4 py-3 sm:py-6 border-t border-border">
                        <ul className="space-y-1">
                            <li>
                                <Link href="/login" className="block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2 transition-colors hover:bg-accent">
                                    <UserRoundCheck /> <span className="hidden sm:inline">{t("login")}</span>
                                </Link>
                            </li>
                            {/* No self sign-up (accounts are made by an admin) and no
                                /register page, so the link went nowhere.
                            <li>
                                <Link href="/register" className="block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2 transition-colors hover:bg-accent">
                                    <UserRoundPlus /> <span className="hidden sm:inline">{t("register")}</span>
                                </Link>
                            </li> */}
                        </ul>
                    </div>
                )}
            </div>


        </div>
    );
}
