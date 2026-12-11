// Customers (T2.5.4): people who answer an organisation's public forms.
export interface CustomerSummary {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  external_id: string | null;
  // finished responses
  responses: number;
  last_response_at: string | null;
}

export interface CustomerRead extends CustomerSummary {
  organisation_id: number;
}

export interface CustomerCreate {
  first_name: string;
  last_name: string;
  email: string;
  phone?: string | null;
  external_id?: string | null;
}

export type CustomerUpdate = Partial<CustomerCreate>;

// A form a customer is asked to answer through a personal link (T2.5.7)
export type AssignmentStatus = "pending" | "answered" | "overdue";

export interface CustomerAssignment {
  id: number;
  form_id: number;
  form_name: string | null;
  customer_id: number;
  customer_name: string | null;
  customer_email: string | null;
  assigned_at: string;
  due_at: string | null;
  answered_at: string | null;
  submission_id: number | null;
  status: AssignmentStatus;
  // the personal link is /public/form/<public_token>?invite=<invite_token>
  invite_token: string | null;
  public_token: string | null;
  // the emailed invitation (T2.6.2): its last email, and when the customer
  // first opened their personal link
  email_status: "queued" | "sent" | "failed" | null;
  email_sent_at: string | null;
  email_count: number;
  opened_at: string | null;
}

export interface InvitationsPayload {
  // left out: everyone assigned who hasn't answered
  assignment_ids?: number[];
  message?: string | null;
  locale?: "en" | "ar" | null;
  // email by default; SMS and WhatsApp go to the customer's phone number (T2.11.18)
  channel?: "email" | "sms" | "whatsapp";
}

export interface InvitationsResult {
  queued: number;
  already_answered: number;
  recently_emailed: number;
  // picked, but with no usable phone number (SMS and WhatsApp)
  no_phone: number;
  // more are waiting than one call sends
  more: boolean;
}

export interface CustomerAssignmentResult {
  created: number;
  already_assigned: number;
  items: CustomerAssignment[];
}
