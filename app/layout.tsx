import type { Metadata } from "next";
import { Geist, Geist_Mono, IBM_Plex_Sans_Arabic } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import "./globals.css";
import SideBar from "@/components/navigation/sidebar/sidebar";
import { HttpMessages } from "@/components/http-messages";
import { directionOf } from "@/i18n/locales";
import { AuthProvider } from "./_providers/auth-provider";
import { SubscriptionBanner } from "@/components/subscription/subscription-banner";
import { CXThemeProvider } from "./_providers/theme-provider";
import { NavigationGuardProvider } from "./_providers/navigation-guard-provider";
import { Toaster } from "react-hot-toast";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Arabic text; not a variable font, so the weights the app uses are listed
const plexArabic = IBM_Plex_Sans_Arabic({
  variable: "--font-plex-arabic",
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth");
  return { title: t("appTitle") };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const dir = directionOf(locale);
  return (
    <html
      lang={locale}
      dir={dir}
      className={`${geistSans.variable} ${geistMono.variable} ${plexArabic.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      {/* Arabic text gets an Arabic font; Latin text keeps the app's font */}
      <body className={`min-h-full min-w-full flex ${locale === "ar" ? "[font-family:var(--font-plex-arabic),Arial,Helvetica,sans-serif]" : ""}`}>
        <NextIntlClientProvider>
          <HttpMessages />
          <CXThemeProvider>
            <Toaster position={dir === "rtl" ? "top-left" : "top-right"} reverseOrder={false} />
            <NavigationGuardProvider>
              <AuthProvider>
                <SubscriptionBanner />
                <SideBar />
                {children}
              </AuthProvider>
            </NavigationGuardProvider>
          </CXThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
