import "dotenv/config";
import path from "node:path";
import ExcelJS from "exceljs";
import cron from "node-cron";
import { db, initDb } from "./db.js";

interface ReportRow {
  queueNumber: number;
  name: string;
  age: number;
  issueDetails: string;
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

function getBookedAppointmentsForToday(): ReportRow[] {
  const todayIst = getIstDatePart(new Date());
  const rows = db
    .prepare(
      `
      SELECT
        full_name AS name,
        age,
        issue_details AS issueDetails,
        created_at
      FROM appointments
      WHERE status = 'Booked'
        AND DATE(created_at) = DATE(?)
      ORDER BY datetime(created_at) ASC
      `,
    )
    .all(todayIst) as Array<{ name: string; age: number; issueDetails: string }>;

  return rows.map((row, index) => ({
    queueNumber: index + 1,
    name: row.name,
    age: row.age,
    issueDetails: row.issueDetails,
  }));
}

async function generateDailyBookedReport(): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Booked Appointments");

  worksheet.columns = [
    { header: "Queue Number", key: "queueNumber", width: 15 },
    { header: "Name", key: "name", width: 28 },
    { header: "Age", key: "age", width: 10 },
    { header: "Issue Details", key: "issueDetails", width: 50 },
  ];

  const rows = getBookedAppointmentsForToday();
  rows.forEach((row) => worksheet.addRow(row));

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const reportPath = path.resolve(process.cwd(), `booked-appointments-${timestamp}.xlsx`);
  await workbook.xlsx.writeFile(reportPath);

  console.log(`Daily report generated successfully: ${reportPath}`);
}

initDb();

// Runs at 1:45 PM every day (IST, 24-hour clock).
cron.schedule(
  "45 13 * * *",
  async () => {
    try {
      await generateDailyBookedReport();
    } catch (error) {
      console.error("Failed to generate daily report:", error);
    }
  },
  { timezone: "Asia/Kolkata" },
);

console.log("Scheduler started: daily booked appointments report at 1:45 PM IST.");
