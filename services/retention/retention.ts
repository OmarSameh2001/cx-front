import { HttpService } from "../http";
import type { RetentionSettings } from "@/dto/retention/retention";

// The organisation's data retention settings (T2.10.24); admin only.
export class RetentionService extends HttpService {
  async getSettings() {
    return this.get<RetentionSettings>("/retention/settings");
  }

  async saveSettings(settings: RetentionSettings) {
    return this.put<RetentionSettings>("/retention/settings", settings);
  }
}
