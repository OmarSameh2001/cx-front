import { HttpService } from "../http";
import type { SlackCheck, SlackSettings } from "@/dto/slack/slack";

// The organisation's own Slack webhook; admin only.
export class SlackService extends HttpService {
  async getSettings() {
    return this.get<SlackSettings>("/slack");
  }

  async setWebhook(webhookUrl: string) {
    return this.put<SlackSettings>("/slack", { webhook_url: webhookUrl });
  }

  async clearWebhook() {
    return this.delete<SlackSettings>("/slack");
  }

  async test() {
    return this.post<SlackCheck>("/slack/test", {});
  }
}
