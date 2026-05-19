import OpenAI from "openai";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { buildBookingPayload, inferEmergencyFromText } from "./booking.js";
import { systemPrompt } from "./arogya-system-prompt.js";
import { createArogyaTools } from "./tools.js";

export interface IncomingMessage {
  phone: string;
  text: string;
  mediaType?: "image" | "audio";
  mediaId?: string;
}

type MissingFieldKey = "fullName" | "age" | "address" | "expectedArrivalTime" | "issueDetails";

interface SessionState {
  clinicId: string;
  fullName?: string;
  age?: number;
  address?: string;
  expectedArrivalTime?: string;
  issueDetails?: string;
  isEmergency: boolean;
  language?: "Hindi" | "Hinglish" | "English";
  history: Array<{ role: "user" | "assistant"; text: string }>;
}

interface LlmExtraction {
  fullName?: string;
  age?: number;
  address?: string;
  expectedArrivalTime?: string;
  issueDetails?: string;
  language?: "Hindi" | "Hinglish" | "English";
}

function mergeExtractions(base: LlmExtraction, override: LlmExtraction): LlmExtraction {
  return {
    fullName: override.fullName?.trim() || base.fullName,
    age:
      typeof override.age === "number" && override.age > 0
        ? override.age
        : base.age,
    address: override.address?.trim() || base.address,
    expectedArrivalTime: override.expectedArrivalTime?.trim() || base.expectedArrivalTime,
    issueDetails: override.issueDetails?.trim() || base.issueDetails,
    language: override.language || base.language,
  };
}

const tools = createArogyaTools();
const sessions = new Map<string, SessionState>();
const DEFAULT_CLINIC_ID = process.env.CLINIC_ID ?? "default-clinic";
let geminiDisabled = false;
let geminiDisableReasonLogged = false;

function shouldDisableGeminiForError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("404 Not Found") || message.includes("not found for API version");
}

function getOrCreateSession(phone: string): SessionState {
  const existing = sessions.get(phone);
  if (existing) {
    return existing;
  }
  const created: SessionState = {
    clinicId: DEFAULT_CLINIC_ID,
    isEmergency: false,
    history: [],
  };
  sessions.set(phone, created);
  return created;
}

function getMissingFields(state: SessionState): MissingFieldKey[] {
  const missing: MissingFieldKey[] = [];
  if (!state.fullName) missing.push("fullName");
  if (!state.age || state.age <= 0) missing.push("age");
  if (!state.address) missing.push("address");
  if (!state.expectedArrivalTime) missing.push("expectedArrivalTime");
  if (!state.issueDetails) missing.push("issueDetails");
  return missing;
}

function nextPromptForField(field: MissingFieldKey): string {
  switch (field) {
    case "fullName":
      return "Ji, aapka poora naam kya hai?";
    case "age":
      return "Ji, aapki age kitni hai?";
    case "address":
      return "Ji, aapka poora address/location batayein?";
    case "expectedArrivalTime":
      return "Aap clinic kitne baje tak pahunch paayenge?";
    case "issueDetails":
      return "Aapko exact problem kya hai, kab se hai, aur symptoms kya hain?";
  }
}

function heuristicExtract(text: string): LlmExtraction {
  const extraction: LlmExtraction = {};
  const normalized = text.toLowerCase();

  const nameMatch = text.match(/(?:mera naam|my name is)\s+([a-zA-Z\s]{2,40}?)(?:\s+hai|$|,)/i);
  if (nameMatch?.[1]) {
    extraction.fullName = nameMatch[1].trim();
  }

  const ageMatch = text.match(/\b(\d{1,3})\b/);
  if (ageMatch) {
    const age = Number(ageMatch[1]);
    if (age > 0 && age < 120) extraction.age = age;
  }

  const addressMatch = text.match(
    /(?:address|location|main|mai|from|se)\s+([a-zA-Z\s]{2,50}?)(?:\s*,|$|\s+aur|\s+mai|\s+i am)/i,
  );
  if (addressMatch?.[1]) {
    extraction.address = addressMatch[1].trim();
  }

  const timeMatch = text.match(
    /(\d{1,2}(?::\d{2})?\s*(?:am|pm|baje)?|subah|shaam|raat|morning|evening)/i,
  );
  if (timeMatch?.[1] && /aunga|aaungi|pahunch|arrive|reach|aaoonga|aungi/i.test(normalized)) {
    extraction.expectedArrivalTime = timeMatch[1].trim();
  }

  if (text.length > 10) {
    extraction.issueDetails = text;
  }
  return extraction;
}

function applyExtraction(state: SessionState, extraction: LlmExtraction): void {
  if (extraction.fullName) state.fullName = extraction.fullName.trim();
  if (typeof extraction.age === "number" && extraction.age > 0) state.age = extraction.age;
  if (extraction.address) state.address = extraction.address.trim();
  if (extraction.expectedArrivalTime) state.expectedArrivalTime = extraction.expectedArrivalTime.trim();
  if (extraction.issueDetails) state.issueDetails = extraction.issueDetails.trim();
  if (extraction.language) state.language = extraction.language;
}

function extractDirectFacts(text: string): LlmExtraction {
  const extracted: LlmExtraction = {};

  const name = text.match(/(?:mera naam|my name is)\s+([a-zA-Z\s]{2,40}?)(?:\s+hai|$|,)/i)?.[1];
  if (name) extracted.fullName = name.trim();

  const age = text.match(/(?:age|umar|umar hai)\s*[:\-]?\s*(\d{1,3})/i)?.[1];
  if (age) {
    const parsedAge = Number(age);
    if (parsedAge > 0 && parsedAge < 120) extracted.age = parsedAge;
  }

  const address = text.match(/(?:address|location)\s*[:\-]?\s*([a-zA-Z\s]{2,60})(?:,|$)/i)?.[1];
  if (address) extracted.address = address.trim();

  const arrival = text.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm|baje))/i)?.[1];
  if (arrival && /aunga|aaungi|arrive|reach|pahunch/i.test(text.toLowerCase())) {
    extracted.expectedArrivalTime = arrival.trim();
  }

  return extracted;
}

async function extractWithGemini(state: SessionState, text: string): Promise<LlmExtraction> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey || geminiDisabled) {
    return {};
  }

  const client = new GoogleGenerativeAI(geminiKey);
  const missingFields = getMissingFields(state);
  const prompt = `
Extract patient registration fields from this message.
Return ONLY JSON with optional keys:
fullName, age, address, expectedArrivalTime, issueDetails, language
language must be one of: Hindi, Hinglish, English

Missing fields currently: ${missingFields.join(", ")}
Message: ${text}
`;

  const modelCandidates = [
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
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
        },
      });
      const response = await model.generateContent(prompt);
      const raw = response.response.text().trim();
      if (!raw) continue;
      try {
        return JSON.parse(raw) as LlmExtraction;
      } catch {
        continue;
      }
    } catch (error) {
      if (shouldDisableGeminiForError(error)) {
        geminiDisabled = true;
        if (!geminiDisableReasonLogged) {
          console.warn("Gemini disabled due to unsupported model access. Falling back automatically.");
          geminiDisableReasonLogged = true;
        }
        return {};
      }
    }
  }

  return {};
}

async function extractWithLlm(state: SessionState, text: string): Promise<LlmExtraction> {
  const heuristic = heuristicExtract(text);

  const geminiResult = await extractWithGemini(state, text);
  if (Object.keys(geminiResult).length > 0) {
    return mergeExtractions(heuristic, geminiResult);
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return heuristic;
  }

  const client = new OpenAI({ apiKey });
  const missingFields = getMissingFields(state);
  const schema = {
    name: "patient_field_extraction",
    schema: {
      type: "object",
      properties: {
        fullName: { type: "string" },
        age: { type: "number" },
        address: { type: "string" },
        expectedArrivalTime: { type: "string" },
        issueDetails: { type: "string" },
        language: { type: "string", enum: ["Hindi", "Hinglish", "English"] },
      },
      additionalProperties: false,
    },
    strict: false,
  } as const;

  const completion = await client.chat.completions.create({
    model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
    temperature: 0,
    response_format: { type: "json_schema", json_schema: schema },
    messages: [
      {
        role: "system",
        content:
          "Extract patient registration fields from each user message. Only return fields explicitly present or strongly inferable.",
      },
      {
        role: "user",
        content: `Missing fields currently: ${missingFields.join(", ")}\nMessage: ${text}`,
      },
    ],
  });

  const content = completion.choices[0]?.message?.content;
  if (!content) {
    return heuristic;
  }
  try {
    const parsed = JSON.parse(content) as LlmExtraction;
    return mergeExtractions(heuristic, parsed);
  } catch {
    return heuristic;
  }
}

async function generateNaturalResponse(state: SessionState, fallback: string): Promise<string> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey && !geminiDisabled) {
    const client = new GoogleGenerativeAI(geminiKey);
    const prompt = `
${systemPrompt}

Conversation context:
${JSON.stringify({
  missing: getMissingFields(state),
  fullName: state.fullName,
  age: state.age,
  address: state.address,
  expectedArrivalTime: state.expectedArrivalTime,
  issueDetails: state.issueDetails,
  isEmergency: state.isEmergency,
})}

Draft reply intent:
${fallback}

Return concise WhatsApp-style response in 2-3 short lines and ask only one question if needed.
`;

    const modelCandidates = [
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
          generationConfig: { temperature: 0.3 },
        });
        const response = await model.generateContent(prompt);
        const text = response.response.text().trim();
        if (text) {
          return text;
        }
      } catch (error) {
        if (shouldDisableGeminiForError(error)) {
          geminiDisabled = true;
          if (!geminiDisableReasonLogged) {
            console.warn("Gemini disabled due to unsupported model access. Falling back automatically.");
            geminiDisableReasonLogged = true;
          }
          break;
        }
      }
    }
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return fallback;
  }

  const client = new OpenAI({ apiKey });
  const completion = await client.chat.completions.create({
    model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
    temperature: 0.3,
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Context: ${JSON.stringify({
          missing: getMissingFields(state),
          fullName: state.fullName,
          age: state.age,
          address: state.address,
          expectedArrivalTime: state.expectedArrivalTime,
          issueDetails: state.issueDetails,
          isEmergency: state.isEmergency,
        })}\nDraft reply intent: ${fallback}`,
      },
    ],
  });

  return completion.choices[0]?.message?.content?.trim() || fallback;
}

export async function handleIncomingPatientMessage(input: IncomingMessage): Promise<string> {
  const state = getOrCreateSession(input.phone);
  state.isEmergency = state.isEmergency || inferEmergencyFromText(input.text);
  state.history.push({ role: "user", text: input.text });

  // Hard parser first so obvious facts are never missed.
  applyExtraction(state, extractDirectFacts(input.text));

  const extraction = await extractWithLlm(state, input.text);
  applyExtraction(state, extraction);

  const missing = getMissingFields(state);
  if (missing.length > 0) {
    const question = nextPromptForField(missing[0]);
    const natural = await generateNaturalResponse(state, question);
    state.history.push({ role: "assistant", text: natural });
    return natural;
  }

  const payload = buildBookingPayload({
    now: new Date(),
    isEmergency: state.isEmergency,
    patientData: {
      clinicId: state.clinicId,
      phoneNumber: input.phone,
      fullName: state.fullName!,
      age: state.age!,
      address: state.address!,
      expectedArrivalTime: state.expectedArrivalTime!,
      issueDetails: state.issueDetails!,
      language: state.language,
    },
  });

  const result = await tools.book_appointment(payload);
  const confirmation =
    result.status === "Booked"
      ? `Aapka appointment book ho gaya hai. Aapka Token Number ${result.tokenNumber} hai. Abhi aapse aage ${result.patientsAhead ?? 0} patients hain.`
      : "Maaf kijiyega, aaj direct booking time over ho gaya hai. Aapki request Pending list me daal di gayi hai, doctor review karke update bhejenge.";

  const natural = await generateNaturalResponse(state, confirmation);
  state.history.push({ role: "assistant", text: natural });
  sessions.delete(input.phone);
  return natural;
}

export function appendIssueDetailsFromImage(phone: string, extractedContext: string): void {
  const state = getOrCreateSession(phone);
  const cleaned = extractedContext.trim();
  if (!cleaned) {
    return;
  }

  state.issueDetails = state.issueDetails
    ? `${state.issueDetails}\n\n[Image Context]\n${cleaned}`
    : `[Image Context]\n${cleaned}`;
  state.history.push({
    role: "assistant",
    text: "Image context captured and attached to patient issue details.",
  });
}
