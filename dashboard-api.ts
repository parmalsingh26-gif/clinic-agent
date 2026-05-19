import { db, initDb } from "./db.js";

export interface DashboardAppointment {
  appointmentId: string;
  token: number | null;
  name: string;
  age: number;
  phone: string | null;
  address: string;
  time: string;
  issueDetails: string;
  status: string;
  isEmergency: boolean;
  createdAt: string;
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

export function getDashboardAppointments(clinicId: string): DashboardAppointment[] {
  initDb();
  const rows = db
    .prepare(
      `
      SELECT
        appointment_id,
        full_name,
        age,
        phone_number,
        address,
        expected_arrival_time,
        issue_details,
        status,
        is_emergency,
        created_at
      FROM appointments
      WHERE clinic_id = ?
      ORDER BY datetime(created_at) DESC
      `,
    )
    .all(clinicId) as Array<{
    appointment_id: string;
    full_name: string;
    age: number;
    phone_number: string | null;
    address: string;
    expected_arrival_time: string;
    issue_details: string;
    status: string;
    is_emergency: number;
    created_at: string;
  }>;

  let todayBookedToken = 0;
  const today = getIstDatePart(new Date());
  const orderedAsc = [...rows].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  const tokenMap = new Map<string, number>();
  for (const row of orderedAsc) {
    if (
      (row.status === "Booked" || row.status === "ApprovedToday") &&
      row.created_at.slice(0, 10) === today
    ) {
      todayBookedToken += 1;
      tokenMap.set(row.appointment_id, todayBookedToken);
    }
  }

  return rows.map((row) => ({
    appointmentId: row.appointment_id,
    token: tokenMap.get(row.appointment_id) ?? null,
    name: row.full_name,
    age: row.age,
    phone: row.phone_number,
    address: row.address,
    time: row.expected_arrival_time,
    issueDetails: row.issue_details,
    status: row.status,
    isEmergency: row.is_emergency === 1,
    createdAt: row.created_at,
  }));
}

export function getDashboardStats(clinicId: string): {
  total: number;
  booked: number;
  pending: number;
  approvedToday: number;
  approvedTomorrow: number;
  emergency: number;
} {
  const appointments = getDashboardAppointments(clinicId);
  return {
    total: appointments.length,
    booked: appointments.filter((a) => a.status === "Booked").length,
    pending: appointments.filter((a) => a.status === "Pending").length,
    approvedToday: appointments.filter((a) => a.status === "ApprovedToday").length,
    approvedTomorrow: appointments.filter((a) => a.status === "ApprovedTomorrow").length,
    emergency: appointments.filter((a) => a.isEmergency).length,
  };
}
