import { HttpService } from "../http";
import type {
  ChannelInfo,
  ChannelResult,
  MarkedRead,
  NotificationChannel,
  NotificationPage,
} from "@/dto/notification/notification";

export class NotificationService extends HttpService {
  async list(params: { before_id?: number; limit?: number; unread_only?: boolean } = {}) {
    const search = new URLSearchParams();
    if (params.before_id) search.set("before_id", String(params.before_id));
    if (params.limit) search.set("limit", String(params.limit));
    if (params.unread_only) search.set("unread_only", "true");
    const query = search.toString();
    return this.get<NotificationPage>(`/notifications${query ? `?${query}` : ""}`);
  }

  async unreadCount() {
    return this.get<{ unread: number }>("/notifications/unread-count");
  }

  async markRead(id: number) {
    return this.post<MarkedRead>(`/notifications/${id}/read`, {});
  }

  async markUnread(id: number) {
    return this.post<MarkedRead>(`/notifications/${id}/unread`, {});
  }

  async markAllRead() {
    return this.post<MarkedRead>("/notifications/read-all", {});
  }

  // organisation admins
  async channels() {
    return this.get<{ channels: ChannelInfo[] }>("/notifications/channels");
  }

  async sendTest(channels: NotificationChannel[]) {
    return this.post<{ results: ChannelResult[] }>("/notifications/test", { channels });
  }
}
