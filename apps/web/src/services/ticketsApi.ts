import { apiClient } from "@/integrations/api/client";
import { uploadFile } from "@/utils/storage";

export type TicketKind = "bug" | "admin";

export interface TicketAttachment {
  type: "image" | "video";
  url: string;
  name?: string;
  mime?: string;
  size?: number;
  preview_key?: string;
  poster_key?: string;
  width?: number;
  height?: number;
  duration?: number;
  animated?: boolean;
}

export interface TicketSummary {
  id: string;
  kind: TicketKind;
  status: "open" | "closed";
  author_id: string;
  author_username: string;
  author_display_name?: string;
  author_avatar_url?: string | null;
  last_message: string;
  message_count: number;
  created_at: string;
  updated_at: string;
  closed_at?: string | null;
  closed_by?: string;
}

export interface TicketMessage {
  id: string;
  ticket_id: string;
  author_id: string;
  author_username: string;
  author_display_name?: string;
  author_avatar_url?: string | null;
  is_staff: boolean;
  body: string;
  attachments: TicketAttachment[];
  created_at: string;
}

export interface Ticket extends TicketSummary {
  messages: TicketMessage[];
  viewer_is_author: boolean;
  can_reply: boolean;
  can_close: boolean;
  can_reopen: boolean;
}

export interface ModerationCounters {
  open_reports: number;
  open_appeals: number;
  open_bug_tickets: number;
  open_admin_tickets: number;
  open_tickets: number;
  total: number;
}

const unwrap = <T>(data: unknown): T => data as T;

export const ticketsApi = {
  async listMine(kind: TicketKind): Promise<TicketSummary[]> {
    const { data } = await apiClient.rawRequest<{ items: TicketSummary[] }>(
      `/api/v1/tickets?kind=${encodeURIComponent(kind)}`,
    );
    return unwrap<{ items?: TicketSummary[] }>(data)?.items ?? [];
  },

  async listStaff(kind: TicketKind, status: "open" | "closed" | "all" = "open"): Promise<TicketSummary[]> {
    const params = new URLSearchParams({ kind, status });
    const { data } = await apiClient.rawRequest<{ items: TicketSummary[] }>(
      `/api/v1/moderation/tickets?${params.toString()}`,
    );
    return unwrap<{ items?: TicketSummary[] }>(data)?.items ?? [];
  },

  async get(id: string): Promise<Ticket> {
    const { data } = await apiClient.rawRequest<Ticket>(`/api/v1/tickets/${encodeURIComponent(id)}`);
    return unwrap<Ticket>(data);
  },

  async create(kind: TicketKind, body: string, attachments: TicketAttachment[]): Promise<Ticket> {
    const { data } = await apiClient.rawRequest<Ticket>("/api/v1/tickets", {
      method: "POST",
      body: JSON.stringify({ kind, body, attachments }),
    });
    return unwrap<Ticket>(data);
  },

  async addMessage(ticketId: string, body: string, attachments: TicketAttachment[]): Promise<TicketMessage> {
    const { data } = await apiClient.rawRequest<TicketMessage>(
      `/api/v1/tickets/${encodeURIComponent(ticketId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify({ body, attachments }),
      },
    );
    return unwrap<TicketMessage>(data);
  },

  async close(ticketId: string): Promise<void> {
    await apiClient.rawRequest(`/api/v1/tickets/${encodeURIComponent(ticketId)}/close`, {
      method: "POST",
    });
  },

  async reopen(ticketId: string): Promise<void> {
    await apiClient.rawRequest(`/api/v1/tickets/${encodeURIComponent(ticketId)}/reopen`, {
      method: "POST",
    });
  },

  async counters(): Promise<ModerationCounters> {
    const { data } = await apiClient.rawRequest<ModerationCounters>("/api/v1/moderation/counters");
    const raw = unwrap<Partial<ModerationCounters>>(data) ?? {};
    return {
      open_reports: Number(raw.open_reports) || 0,
      open_appeals: Number(raw.open_appeals) || 0,
      open_bug_tickets: Number(raw.open_bug_tickets) || 0,
      open_admin_tickets: Number(raw.open_admin_tickets) || 0,
      open_tickets: Number(raw.open_tickets) || 0,
      total: Number(raw.total) || 0,
    };
  },
};

const mimeFromName = (name: string): string => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["mp4", "m4v"].includes(ext)) return "video/mp4";
  if (ext === "webm") return "video/webm";
  if (ext === "mov") return "video/quicktime";
  if (ext === "gif") return "image/gif";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
};

/** Upload one photo/video into the private ticket namespace and return its metadata. */
export async function uploadTicketAttachment(
  file: File,
  userId: string,
  onProgress?: (percent: number) => void,
): Promise<TicketAttachment> {
  const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const key = `${userId}/tickets/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const uploaded = await uploadFile(
    "uploads",
    key,
    file,
    undefined,
    false,
    onProgress,
  );
  const isVideo = file.type.startsWith("video/") || Boolean(uploaded.video);
  return {
    type: isVideo ? "video" : "image",
    url: uploaded.path,
    name: file.name,
    mime: file.type || mimeFromName(file.name),
    size: file.size,
    ...(uploaded.variants
      ? {
          preview_key: uploaded.variants.preview_key,
          width: uploaded.variants.width,
          height: uploaded.variants.height,
        }
      : {}),
    ...(uploaded.video
      ? {
          poster_key: uploaded.video.poster_key,
          ...(uploaded.video.width ? { width: uploaded.video.width } : {}),
          ...(uploaded.video.height ? { height: uploaded.video.height } : {}),
          ...(uploaded.video.duration ? { duration: uploaded.video.duration } : {}),
          ...(uploaded.video.animated ? { animated: true } : {}),
        }
      : {}),
  };
}
