import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  // Other sites can't frame the app's pages, except the public form pages,
  // which customers embed on their own sites.
  async headers() {
    return [
      {
        source: "/((?!public/form/).*)",
        headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'self'" }],
      },
    ];
  },
};

// the language of each request comes from i18n/request.ts
const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

export default withNextIntl(nextConfig);
