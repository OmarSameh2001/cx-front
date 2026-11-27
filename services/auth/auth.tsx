import { LoginResponse } from "@/dto/auth/login";
import { LinkedIdentity, SignInSettings, SignInSettingsResponse, SSOProvidersResponse } from "@/dto/auth/sso";
import { HttpService } from "../http";


export class AuthService extends HttpService {

    async employeeLogin(email: string, password: string) {
        return this.post<LoginResponse>("/auth/employee/login", { email, password });
    }

    async logout() {
        return this.post("/auth/logout", {});
    }

    async logoutAll() {
        return this.post("/auth/logout-all", {});
    }

    async me() {
        return this.get("/auth/me");
    }

    // the signed-in employee, read fresh (after signing in with Google or Microsoft)
    async session() {
        return this.get<LoginResponse>("/auth/session");
    }

    // the language saved on the account (null: follow the browser)
    async savePreferences(locale: string | null) {
        return this.put<{ locale: string | null }>("/auth/me/preferences", { locale });
    }

    async refresh() {
        await this.onUnauthorized();
    }

    // --- Google, Microsoft... ---------------------------------------------------

    async ssoProviders() {
        return this.get<SSOProvidersResponse>("/auth/sso/providers");
    }

    // Opened by the browser (a link, never fetched): it goes on to the provider.
    ssoStartUrl(provider: string, next: string) {
        return `${this.baseUrl}/auth/sso/${encodeURIComponent(provider)}/start?next=${encodeURIComponent(next)}`;
    }

    // Asks for the password again; returns the URL the browser must open.
    async linkStart(provider: string, password: string) {
        return this.post<{ url: string }>(`/auth/sso/${encodeURIComponent(provider)}/link`, { password });
    }

    async identities() {
        return this.get<LinkedIdentity[]>("/auth/sso/identities");
    }

    async unlink(id: number) {
        return this.delete<void>(`/auth/sso/identities/${id}`);
    }

    async signInSettings() {
        return this.get<SignInSettingsResponse>("/auth/sso/settings");
    }

    async updateSignInSettings(settings: SignInSettings) {
        return this.put<SignInSettingsResponse>("/auth/sso/settings", settings);
    }
}
