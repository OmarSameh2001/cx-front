"use client"
import { BrainCircuit, Building, ChartColumn, ClipboardList, Form, History, LayoutDashboard, LogOut, UserCog, UserLock, UserRound, UserRoundCheck, UserRoundPlus, UserStar, Workflow } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Messages } from "@/i18n/messages";
import { AuthService } from "@/services/auth/auth";
import Link from "next/link";
import { useAuth } from "@/app/_providers/auth-provider";
import { useNavigationGuard } from "@/app/_providers/navigation-guard-provider";
import { showWarningToast } from "@/utils/toaster/toaster";
import { ThemeToggle } from "../../theme-toggle/theme";
import { NotificationBell } from "../../notifications/bell";
import { LanguageSwitch } from "../../language-switch/language-switch";

type icon = React.ReactNode;
type Label = keyof Messages["navigation"];
type NavItem =
    | { label: Label; href: string; children?: never; icon?: icon; permission: string }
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
        label: "form",
        icon: <Form />,
        href: "/form",
        permission: "forms",
    },
    {
        label: "visualisation", permission: "visualisation", href: '#'//"/visualisation"
        , icon: <ChartColumn />
    },
    {
        label: "workflow",
        icon: <Workflow />,
        href: '#',//"/workflow",
        permission: "workflows",
    },
    { label: "visionIntelligence", permission: "vision-intelligence", href: '#',//"/vision-intelligence",
     icon: <BrainCircuit /> },
    { label: "organisation", permission: "organisations", href: "/organisation", icon: <Building /> },
    { label: "customers", permission: "customers", href: '#',//"/customers",
     icon: <UserStar /> },
    { label: "employees", permission: "employees", href: "/employees", icon: <UserCog /> },
    { label: "roles", permission: "roles", href: "/roles", icon: <UserLock /> },
    { label: "audit", permission: "audit", href: "/audit", icon: <History /> },
];

const authService = new AuthService();

export default function SideBar() {
    const t = useTranslations("navigation");
    const { permissions, isAdmin, user, loading, clearAuth } = useAuth();
    const { isGuarded } = useNavigationGuard();

    const hasPermission = (permission: string) =>
        isAdmin || Object.keys(permissions).some(k => k.startsWith(permission + ':'));

    async function handleLogout() {
        if (isGuarded) {
            showWarningToast(t("examInProgress"));
            return;
        }
        await authService.logout();
        clearAuth();
    }


    return (
        // z-40: sticky makes the sidebar its own stacking layer, so the bell's
        // dropdown only shows above the page if the sidebar is; dialogs (z-50)
        // still cover it
        <div className="sticky top-0 z-40 flex h-screen flex-col justify-between border-e border-border bg-background text-foreground max-w-xs">
            <div className="px-1 sm:px-4 py-3 sm:py-6 flex flex-col justify-center items-center">
                <Link href="/" className="flex flex-col sm:flex-row h-10 sm:w-32 gap-2 justify-center items-center rounded-lg bg-background/500 text-xs text-foreground">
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
                    {navItems.filter(item => !item.permission || hasPermission(item.permission)).map((item) =>
                        item.children ? (
                            <li key={item.label}>
                                <details className="group [&_summary::-webkit-details-marker]:hidden">
                                    <summary className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-2">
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
                                                    className="block rounded-lg px-6 py-2 text-sm font-medium"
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
                                    className="block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2"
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
                                <button onClick={handleLogout} className="w-full block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2 text-destructive">
                                    <LogOut className="rtl:-scale-x-100" /> <span className="hidden sm:inline">{t("logout")}</span>
                                </button>
                            </li>
                        </ul>
                    </div>
                )}
                {!loading && !user?.id && (
                    <div className="px-1 sm:px-4 py-3 sm:py-6 border-t border-border">
                        <ul className="space-y-1">
                            <li>
                                <Link href="/login" className="block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2">
                                    <UserRoundCheck /> <span className="hidden sm:inline">{t("login")}</span>
                                </Link>
                            </li>
                            <li>
                                <Link href="/register" className="block rounded-lg px-2 py-2 text-sm font-medium flex items-center gap-2">
                                    <UserRoundPlus /> <span className="hidden sm:inline">{t("register")}</span>
                                </Link>
                            </li>
                        </ul>
                    </div>
                )}
            </div>


        </div>
    );
}
