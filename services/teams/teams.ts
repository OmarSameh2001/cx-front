import { HttpService } from "../http";
import type { TeamsCheck, TeamsSettings } from "@/dto/teams/teams";

// The organisation's own Teams webhook; admin only.
export class TeamsService extends HttpService {
  async getSettings() {
    return this.get<TeamsSettings>("/teams");
  }

  async setWebhook(webhookUrl: string) {
    return this.put<TeamsSettings>("/teams", { webhook_url: webhookUrl });
  }

  async clearWebhook() {
    return this.delete<TeamsSettings>("/teams");
  }

  async test() {
    return this.post<TeamsCheck>("/teams/test", {});
  }
}
