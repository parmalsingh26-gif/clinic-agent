import crypto from "node:crypto";
import type { AppointmentStatus, BookAppointmentInput } from "./arogya-system-prompt.js";

export interface PatientData {
  clinicId: string;
  phoneNumber: string;
  fullName: string;
  age: number;
  address: string;
  expectedArrivalTime: string;
  issueDetails: string;
  language?: "Hindi" | "Hinglish" | "English";
  mediaUrls?: string[];
}

export interface BuildBookingOptions {
  now?: Date;
  patientData: PatientData;
  isEmergency: boolean;
}

const IST_TIMEZONE = "Asia/Kolkata";
const BOOKING_CUTOFF_HOUR_24 = 14;

function getIstHour(now: Date): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    hour12: false,
    timeZone: IST_TIMEZONE,
  }).format(now);
  return Number(hour);
}

export function statusFromTime(now: Date): AppointmentStatus {
  const istHour = getIstHour(now);
  return istHour < BOOKING_CUTOFF_HOUR_24 ? "Booked" : "Pending";
}

export function buildBookingPayload(options: BuildBookingOptions): BookAppointmentInput {
  const now = options.now ?? new Date();
  const status = statusFromTime(now);

  return {
    clinicId: options.patientData.clinicId,
    phoneNumber: options.patientData.phoneNumber,
    fullName: options.patientData.fullName,
    age: options.patientData.age,
    address: options.patientData.address,
    expectedArrivalTime: options.patientData.expectedArrivalTime,
    issueDetails: options.patientData.issueDetails,
    status,
    isEmergency: options.isEmergency,
    language: options.patientData.language,
    mediaUrls: options.patientData.mediaUrls,
  };
}

export function generateAppointmentId(): string {
  return `apt_${crypto.randomUUID()}`;
}

export function inferEmergencyFromText(text: string): boolean {
  const normalized = text.toLowerCase();
  const emergencyKeywords = [
    "heavy bleeding",
    "heart pain",
    "unconscious",
    "bohot dard",
    "accident",
  ];
  return emergencyKeywords.some((keyword) => normalized.includes(keyword));
}
