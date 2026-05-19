import { db, initDb } from "./db.js";
import { sendWhatsAppMessage } from "./whatsapp.js";

type ApprovalDecision = "ApprovedToday" | "ApprovedTomorrow";

interface ParsedCommand {
  target: string;
  decision: ApprovalDecision;
}

function parseDoctorCommand(message: string): ParsedCommand | null {
  const match = message
    .trim()
    .match(/^approve\s+([a-zA-Z0-9_\-]+)\s+(today|tomorrow)$/i);
  if (!match) {
    return null;
  }
  return {
    target: match[1],
    decision: match[2].toLowerCase() === "today" ? "ApprovedToday" : "ApprovedTomorrow",
  };
}

function getIstDatePart(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function resolveAppointmentId(target: string): string | null {
  const byId = db
    .prepare(
      `
      SELECT appointment_id
      FROM appointments
      WHERE appointment_id = ?
        AND status = 'Pending'
      `,
    )
    .get(target) as { appointment_id: string } | undefined;

  if (byId?.appointment_id) {
    return byId.appointment_id;
  }

  if (!/^\d+$/.test(target)) {
    return null;
  }
  const pendingIndex = Number(target);
  if (pendingIndex <= 0) {
    return null;
  }
  const today = getIstDatePart(new Date());
  const byToken = db
    .prepare(
      `
      WITH ranked AS (
        SELECT
          appointment_id,
          ROW_NUMBER() OVER (ORDER BY datetime(created_at) ASC) AS queue_number
        FROM appointments
        WHERE status = 'Pending'
          AND DATE(created_at) = DATE(?)
      )
      SELECT appointment_id
      FROM ranked
      WHERE queue_number = ?
      `,
    )
    .get(today, pendingIndex) as { appointment_id: string } | undefined;

  return byToken?.appointment_id ?? null;
}

export async function processDoctorCommand(doctorMessage: string): Promise<string> {
  initDb();
  const parsed = parseDoctorCommand(doctorMessage);
  if (!parsed) {
    return "Command samajh nahi aaya. Format use karein: Approve [Token/ID] today|tomorrow";
  }

  const appointmentId = resolveAppointmentId(parsed.target);
  if (!appointmentId) {
    return `Pending appointment nahi mila for "${parsed.target}".`;
  }

  const updatedAt = new Date().toISOString();
  db.prepare(
    `
    UPDATE appointments
    SET status = ?, updated_at = ?
    WHERE appointment_id = ?
    `,
  ).run(parsed.decision, updatedAt, appointmentId);

  const patient = db
    .prepare(
      `
      SELECT full_name, phone_number
      FROM appointments
      WHERE appointment_id = ?
      `,
    )
    .get(appointmentId) as { full_name: string; phone_number: string } | undefined;

  if (!patient?.phone_number) {
    return `Appointment ${appointmentId} approve ho gaya, lekin patient phone missing hai.`;
  }

  const patientMessage =
    parsed.decision === "ApprovedToday"
      ? "Doctor sahab ne aapki request approve kar di hai. Aap aaj aa sakte hain."
      : "Aaj bahut bheed hone ke karan, doctor sahab ne aapko kal ke liye approve kiya hai. Aap kal aa sakte hain.";

  try {
    await sendWhatsAppMessage({ toPhone: patient.phone_number, messageBody: patientMessage });
    return `Done. ${patient.full_name} (${appointmentId}) marked as ${parsed.decision} and patient notified.`;
  } catch (error) {
    console.error("Patient notify failed after approval:", error);
    return `Done. ${patient.full_name} (${appointmentId}) marked as ${parsed.decision}, but WhatsApp notify failed. Check internet/token and retry notification.`;
  }
}
