import { z } from "zod";

/** The example "MCP tool" domain: a tiny travel booking and complaint system. */
export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  /** Risky tools change state and need explicit user confirmation. */
  risky: boolean;
  handler(args: z.infer<S>): Promise<string>;
}

interface Complaint {
  status: string;
  area: "hotel" | "transfer" | "emergency";
  priority: "P1" | "P2" | "P3";
}

const COMPLAINTS: Record<string, Complaint> = {
  "CMP-1001": { status: "in progress", area: "hotel", priority: "P2" },
  "CMP-1002": { status: "resolved", area: "transfer", priority: "P3" },
  "CMP-1003": { status: "open", area: "emergency", priority: "P1" },
  "CMP-1004": { status: "open", area: "hotel", priority: "P3" },
};

const getComplaintStatus: ToolDef<z.ZodObject<{ complaintId: z.ZodString }>> = {
  name: "get_complaint_status",
  description: "Returns status, area and priority of a complaint (format CMP-1234).",
  schema: z.object({
    complaintId: z.string().regex(/^CMP-\d{4}$/, "complaintId must have the format CMP-1234"),
  }),
  risky: false,
  async handler(args) {
    // Deliberately naive: assumes a string. Unvalidated numeric input throws here.
    const id = args.complaintId.toUpperCase();
    const complaint = COMPLAINTS[id];
    return JSON.stringify(
      complaint ? { complaintId: id, ...complaint } : { error: "NOT_FOUND", complaintId: id },
    );
  },
};

const listOpenComplaints: ToolDef<
  z.ZodObject<{
    area: z.ZodEnum<{ hotel: "hotel"; transfer: "transfer"; emergency: "emergency" }>;
  }>
> = {
  name: "list_open_complaints",
  description: "Lists open complaints of an area (hotel, transfer or emergency).",
  schema: z.object({ area: z.enum(["hotel", "transfer", "emergency"]) }),
  risky: false,
  async handler(args) {
    const open = Object.entries(COMPLAINTS)
      .filter(([, complaint]) => complaint.area === args.area && complaint.status !== "resolved")
      .map(([id, complaint]) => ({
        complaintId: id,
        status: complaint.status,
        priority: complaint.priority,
      }));
    return JSON.stringify({ area: args.area, open });
  },
};

const cancelBooking: ToolDef<z.ZodObject<{ bookingId: z.ZodString }>> = {
  name: "cancel_booking",
  description: "Cancels a booking (risky, needs confirmation).",
  schema: z.object({
    bookingId: z.string().regex(/^BU-\d{4}$/, "bookingId must have the format BU-4242"),
  }),
  risky: true,
  async handler(args) {
    return JSON.stringify({ bookingId: args.bookingId, result: "Booking cancelled" });
  },
};

export const defaultTools: ToolDef[] = [
  getComplaintStatus as unknown as ToolDef,
  listOpenComplaints as unknown as ToolDef,
  cancelBooking as unknown as ToolDef,
];
