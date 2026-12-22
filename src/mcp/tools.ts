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
  area: "hotel" | "transfer" | "notfall";
  priority: "P1" | "P2" | "P3";
}

const COMPLAINTS: Record<string, Complaint> = {
  "REK-1001": { status: "in Bearbeitung", area: "hotel", priority: "P2" },
  "REK-1002": { status: "gelöst", area: "transfer", priority: "P3" },
  "REK-1003": { status: "offen", area: "notfall", priority: "P1" },
  "REK-1004": { status: "offen", area: "hotel", priority: "P3" },
};

const getComplaintStatus: ToolDef<z.ZodObject<{ complaintId: z.ZodString }>> = {
  name: "get_complaint_status",
  description: "Liefert Status, Bereich und Priorität einer Reklamation (Format REK-1234).",
  schema: z.object({
    complaintId: z
      .string()
      .regex(/^REK-\d{4}$/, "complaintId muss dem Format REK-1234 entsprechen"),
  }),
  risky: false,
  async handler(args) {
    // Deliberately naive: assumes a string. Unvalidated numeric input throws here.
    const id = args.complaintId.toUpperCase();
    const t = COMPLAINTS[id];
    return JSON.stringify(t ? { complaintId: id, ...t } : { error: "NOT_FOUND", complaintId: id });
  },
};

const listOpenComplaints: ToolDef<
  z.ZodObject<{
    area: z.ZodEnum<{ hotel: "hotel"; transfer: "transfer"; notfall: "notfall" }>;
  }>
> = {
  name: "list_open_complaints",
  description: "Listet offene Reklamationen eines Bereichs (hotel, transfer oder notfall).",
  schema: z.object({ area: z.enum(["hotel", "transfer", "notfall"]) }),
  risky: false,
  async handler(args) {
    const open = Object.entries(COMPLAINTS)
      .filter(([, t]) => t.area === args.area && t.status !== "gelöst")
      .map(([id, t]) => ({ complaintId: id, status: t.status, priority: t.priority }));
    return JSON.stringify({ area: args.area, open });
  },
};

const cancelBooking: ToolDef<z.ZodObject<{ bookingId: z.ZodString }>> = {
  name: "cancel_booking",
  description: "Storniert eine Buchung (riskant, erfordert Bestätigung).",
  schema: z.object({
    bookingId: z.string().regex(/^BU-\d{4}$/, "bookingId muss dem Format BU-4242 entsprechen"),
  }),
  risky: true,
  async handler(args) {
    return JSON.stringify({ bookingId: args.bookingId, result: "Buchung storniert" });
  },
};

export const defaultTools: ToolDef[] = [
  getComplaintStatus as unknown as ToolDef,
  listOpenComplaints as unknown as ToolDef,
  cancelBooking as unknown as ToolDef,
];
