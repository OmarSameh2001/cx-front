import { HttpService } from "../http";

export class PasswordService extends HttpService {
  // Always accepted: the answer never says whether the email has an account.
  async forgot(email: string) {
    return this.post<{ accepted: boolean }>("/passwords/forgot", { email });
  }

  // The token comes from the emailed link.
  async reset(token: string, password: string) {
    return this.post<{ ok: boolean; revoked: number }>("/passwords/reset", { token, password });
  }

  // The signed-in employee changes their own password; other sessions end.
  async change(currentPassword: string, newPassword: string) {
    return this.post<{ ok: boolean; revoked: number }>("/passwords/change", {
      current_password: currentPassword,
      new_password: newPassword,
    });
  }

  // An admin emails an employee a reset link (employees:update).
  async sendResetLink(employeeId: number) {
    return this.post<{ sent: boolean }>(`/passwords/employees/${employeeId}/reset-link`, {});
  }
}
