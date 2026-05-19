-- Minimal schema reference for Arogya Assistant appointment handling.
-- Includes required isEmergency flag and pending approval states.

CREATE TABLE IF NOT EXISTS appointments (
  appointment_id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  full_name TEXT NOT NULL,
  age INTEGER NOT NULL CHECK (age > 0),
  address TEXT NOT NULL,
  expected_arrival_time TEXT NOT NULL,
  issue_details TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Booked', 'Pending', 'ApprovedToday', 'ApprovedTomorrow')),
  is_emergency BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_appointments_clinic_status
  ON appointments (clinic_id, status);

CREATE INDEX IF NOT EXISTS idx_appointments_emergency
  ON appointments (is_emergency);
