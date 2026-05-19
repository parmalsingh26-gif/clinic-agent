import type {
  ArogyaTools,
  AppointmentStatus,
  BookAppointmentInput,
  BookAppointmentOutput,
  CheckQueueStatusInput,
  QueueStatus,
} from "./arogya-system-prompt.js";
import { db, initDb } from "./db.js";
import { generateAppointmentId } from "./booking.js";

const AVG_MINUTES_PER_PATIENT = 8;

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

function getActiveStatuses(): AppointmentStatus[] {
  return ["Booked", "ApprovedToday"];
}

function getPatientsAheadForToday(clinicId: string): number {
  const todayIst = getIstDatePart(new Date());
  const activeStatuses = getActiveStatuses();

  const row = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM appointments
      WHERE clinic_id = ?
        AND status IN (?, ?)
        AND DATE(created_at) = DATE(?)
      `,
    )
    .get(clinicId, activeStatuses[0], activeStatuses[1], todayIst) as { count: number };

  return row.count;
}

function bookAppointment(input: BookAppointmentInput): BookAppointmentOutput {
  const appointmentId = generateAppointmentId();
  const nowIso = new Date().toISOString();
  const patientsAhead = getPatientsAheadForToday(input.clinicId);
  const tokenNumber = input.status === "Booked" ? patientsAhead + 1 : undefined;

  db.prepare(
    `
    INSERT INTO appointments (
      appointment_id,
      clinic_id,
      phone_number,
      full_name,
      age,
      address,
      expected_arrival_time,
      issue_details,
      status,
      is_emergency,
      created_at,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    appointmentId,
    input.clinicId,
    input.phoneNumber,
    input.fullName,
    input.age,
    input.address,
    input.expectedArrivalTime,
    input.issueDetails,
    input.status,
    input.isEmergency ? 1 : 0,
    nowIso,
    nowIso,
  );

  return {
    appointmentId,
    tokenNumber,
    status: input.status,
    patientsAhead: input.status === "Booked" ? patientsAhead : undefined,
  };
}

function checkQueueStatus(input: CheckQueueStatusInput): QueueStatus {
  const patientsAhead = getPatientsAheadForToday(input.clinicId);
  return {
    tokenNumber: patientsAhead + 1,
    patientsAhead,
    estimatedWaitMinutes: patientsAhead * AVG_MINUTES_PER_PATIENT,
  };
}

let bootstrapped = false;
function ensureBootstrapped(): void {
  if (bootstrapped) {
    return;
  }
  initDb();
  bootstrapped = true;
}

export function createArogyaTools(): ArogyaTools {
  ensureBootstrapped();

  return {
    check_queue_status: async (input: CheckQueueStatusInput) => checkQueueStatus(input),
    book_appointment: async (input: BookAppointmentInput) => bookAppointment(input),
  };
}
