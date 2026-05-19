import "dotenv/config";
import express from "express";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import OpenAI from "openai";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { appendIssueDetailsFromImage, handleIncomingPatientMessage } from "./ai-agent.js";
import { getDashboardAppointments, getDashboardStats } from "./dashboard-api.js";
import { processDoctorCommand } from "./doctor-approval.js";
import { downloadWhatsAppMedia, sendWhatsAppMessage } from "./whatsapp.js";

const app = express();
app.use(express.json());
const ROOT_DIR = process.cwd();
const DASHBOARD_FILE = path.join(ROOT_DIR, "clinic-agent-dashboard.html");
let geminiVisionDisabled = false;
let geminiVisionDisableReasonLogged = false;

function shouldDisableGeminiForError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("404 Not Found") || message.includes("not found for API version");
}

function getTextMessage(body: any): string | undefined {
  return body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.text?.body;
}

function getSenderPhone(body: any): string | undefined {
  return body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.from;
}

function getMessageType(body: any): string | undefined {
  return body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.type;
}

function getMediaId(body: any, type: string): string | undefined {
  return body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.[type]?.id;
}

function extensionFromMime(mimeType?: string): string {
  if (!mimeType) return "bin";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("mpeg")) return "mp3";
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("webm")) return "webm";
  if (mimeType.includes("jpeg")) return "jpg";
  if (mimeType.includes("png")) return "png";
  return "bin";
}

async function transcribeAudioBuffer(buffer: Buffer, mimeType?: string): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY missing for audio transcription.");
  }

  const client = new OpenAI({ apiKey });
  const ext = extensionFromMime(mimeType);
  const tempPath = path.join(os.tmpdir(), `arogya-audio-${Date.now()}.${ext}`);

  await fs.writeFile(tempPath, buffer);
  try {
    const transcription = await client.audio.transcriptions.create({
      file: fsSync.createReadStream(tempPath),
      model: "whisper-1",
    });
    return transcription.text.trim();
  } finally {
    await fs.unlink(tempPath).catch(() => undefined);
  }
}

async function extractMedicalContextFromImage(buffer: Buffer, mimeType?: string): Promise<string> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey && !geminiVisionDisabled) {
    const client = new GoogleGenerativeAI(geminiKey);
    const base64 = buffer.toString("base64");
    const mediaType = mimeType ?? "image/jpeg";
    const modelCandidates = [
      process.env.GEMINI_VISION_MODEL,
      process.env.GEMINI_MODEL,
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-2.0-flash",
      "gemini-1.5-flash-latest",
      "gemini-1.5-pro-latest",
    ].filter(Boolean) as string[];

    for (const modelName of modelCandidates) {
      try {
        const model = client.getGenerativeModel({
          model: modelName,
          generationConfig: { temperature: 0 },
        });
        const response = await model.generateContent([
          { text: "Extract any medical context, visible symptoms, or prescription details from this image." },
          { inlineData: { mimeType: mediaType, data: base64 } },
        ]);
        const text = response.response.text().trim();
        if (text) return text;
      } catch (error) {
        if (shouldDisableGeminiForError(error)) {
          geminiVisionDisabled = true;
          if (!geminiVisionDisableReasonLogged) {
            console.warn("Gemini vision disabled due to unsupported model access. Falling back.");
            geminiVisionDisableReasonLogged = true;
          }
          break;
        }
      }
    }
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return "";
  }
  const client = new OpenAI({ apiKey });
  const mediaType = mimeType ?? "image/jpeg";
  const base64 = buffer.toString("base64");
  const dataUrl = `data:${mediaType};base64,${base64}`;

  const completion = await client.chat.completions.create({
    model: process.env.OPENAI_VISION_MODEL ?? "gpt-4o-mini",
    temperature: 0,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "Extract any medical context, visible symptoms, or prescription details from this image.",
          },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ],
  });

  return completion.choices[0]?.message?.content?.trim() ?? "";
}

async function runAiAgentLogic(input: {
  phone: string;
  text: string;
  mediaType?: "image" | "audio";
  mediaId?: string;
}): Promise<string> {
  return handleIncomingPatientMessage(input);
}

app.get("/", (_req, res) => {
  return res.json({
    service: "Arogya Assistant API",
    health: "ok",
    dashboard: "/dashboard",
    webhookGet: "/webhook",
    webhookPost: "/webhook",
    testMessage: "/api/test-message",
  });
});

app.get("/api/config-status", (_req, res) => {
  return res.json({
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    whatsappConfigured: Boolean(
      process.env.WHATSAPP_ACCESS_TOKEN &&
        process.env.WHATSAPP_PHONE_NUMBER_ID &&
        process.env.WHATSAPP_VERIFY_TOKEN,
    ),
    doctorPhoneConfigured: Boolean(process.env.DOCTOR_PHONE_NUMBER),
  });
});

app.post("/api/test-message", async (req, res) => {
  try {
    const phone = String(req.body?.phone ?? "").trim();
    const text = String(req.body?.text ?? "").trim();
    if (!phone || !text) {
      return res.status(400).json({ error: "Use { phone, text }" });
    }

    const aiReply = await runAiAgentLogic({ phone, text });
    return res.json({ ok: true, aiReply });
  } catch (error) {
    console.error("Test message failed:", error);
    return res.status(500).json({ error: "Test message failed" });
  }
});

app.get("/dashboard", (_req, res) => {
  return res.sendFile(DASHBOARD_FILE);
});

app.get("/clinic-agent-dashboard.html", (_req, res) => {
  return res.sendFile(DASHBOARD_FILE);
});

app.get("/api/dashboard/stats", (req, res) => {
  try {
    const clinicId = String(req.query.clinicId ?? process.env.CLINIC_ID ?? "default-clinic");
    const stats = getDashboardStats(clinicId);
    return res.json(stats);
  } catch (error) {
    console.error("Dashboard stats failed:", error);
    return res.status(500).json({ error: "Failed to fetch stats" });
  }
});

app.get("/api/dashboard/appointments", (req, res) => {
  try {
    const clinicId = String(req.query.clinicId ?? process.env.CLINIC_ID ?? "default-clinic");
    const appointments = getDashboardAppointments(clinicId);
    return res.json({ appointments });
  } catch (error) {
    console.error("Dashboard appointments failed:", error);
    return res.status(500).json({ error: "Failed to fetch appointments" });
  }
});

app.post("/api/dashboard/approve", async (req, res) => {
  try {
    const appointmentId = String(req.body?.appointmentId ?? "").trim();
    const when = String(req.body?.when ?? "").toLowerCase();
    if (!appointmentId || (when !== "today" && when !== "tomorrow")) {
      return res.status(400).json({
        error: "Invalid payload. Use { appointmentId: string, when: 'today' | 'tomorrow' }",
      });
    }

    const doctorCommand = `Approve ${appointmentId} ${when}`;
    const result = await processDoctorCommand(doctorCommand);
    return res.json({ ok: true, result });
  } catch (error) {
    console.error("Dashboard approve failed:", error);
    return res.status(500).json({ error: "Approval failed" });
  }
});

app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (
    mode === "subscribe" &&
    token === process.env.WHATSAPP_VERIFY_TOKEN &&
    typeof challenge === "string"
  ) {
    return res.status(200).send(challenge);
  }

  return res.sendStatus(403);
});

app.post("/webhook", async (req, res) => {
  try {
    const phone = getSenderPhone(req.body);
    const messageType = getMessageType(req.body);
    const text = getTextMessage(req.body);

    if (!phone) {
      return res.sendStatus(200);
    }

    const doctorPhone = process.env.DOCTOR_PHONE_NUMBER;
    if (doctorPhone && phone === doctorPhone && text) {
      const doctorResult = await processDoctorCommand(text);
      await sendWhatsAppMessage({ toPhone: phone, messageBody: doctorResult });
      return res.sendStatus(200);
    }

    if (messageType === "audio" || messageType === "image") {
      const mediaId = getMediaId(req.body, messageType);
      if (mediaId) {
        console.log(`Received ${messageType} media`, { phone, mediaId });
      }

      if (!mediaId) {
        await sendWhatsAppMessage({
          toPhone: phone,
          messageBody: "Ji, media receive hua lekin process nahi ho paya. Kripya dobara bhej dein.",
        });
        return res.sendStatus(200);
      }

      const downloaded = await downloadWhatsAppMedia(mediaId);
      if (messageType === "audio") {
        const transcribedText = await transcribeAudioBuffer(downloaded.buffer, downloaded.mimeType);
        const aiReply = await runAiAgentLogic({ phone, text: transcribedText || "Audio received" });
        await sendWhatsAppMessage({ toPhone: phone, messageBody: aiReply });
        return res.sendStatus(200);
      }

      const extractedContext = await extractMedicalContextFromImage(
        downloaded.buffer,
        downloaded.mimeType,
      );
      appendIssueDetailsFromImage(phone, extractedContext);
      await sendWhatsAppMessage({
        toPhone: phone,
        messageBody: "Maine aapki report/photo padh li hai aur doctor ki file mein add kar di hai.",
      });
      return res.sendStatus(200);
    }

    if (!text) {
      return res.sendStatus(200);
    }

    const aiReply = await runAiAgentLogic({ phone, text });
    await sendWhatsAppMessage({ toPhone: phone, messageBody: aiReply });

    return res.sendStatus(200);
  } catch (error) {
    console.error("Webhook handling failed:", error);
    return res.sendStatus(500);
  }
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`Arogya webhook server running on port ${port}`);
});
