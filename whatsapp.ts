interface SendWhatsAppMessageInput {
  toPhone: string;
  messageBody: string;
}

export interface DownloadedWhatsAppMedia {
  buffer: Buffer;
  mimeType?: string;
  sha256?: string;
}

function getWhatsAppAccessToken(): string {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error("Missing WHATSAPP_ACCESS_TOKEN environment variable.");
  }
  return accessToken;
}

export async function downloadWhatsAppMedia(mediaId: string): Promise<DownloadedWhatsAppMedia> {
  const accessToken = getWhatsAppAccessToken();
  const metadataEndpoint = `https://graph.facebook.com/v17.0/${mediaId}`;

  const metadataResponse = await fetch(metadataEndpoint, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!metadataResponse.ok) {
    const errorBody = await metadataResponse.text();
    throw new Error(`Media metadata error ${metadataResponse.status}: ${errorBody}`);
  }

  const metadata = (await metadataResponse.json()) as {
    url?: string;
    mime_type?: string;
    sha256?: string;
  };

  if (!metadata.url) {
    throw new Error(`WhatsApp media URL missing for mediaId=${mediaId}`);
  }

  const fileResponse = await fetch(metadata.url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!fileResponse.ok) {
    const errorBody = await fileResponse.text();
    throw new Error(`Media download error ${fileResponse.status}: ${errorBody}`);
  }

  const arrayBuffer = await fileResponse.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    mimeType: metadata.mime_type,
    sha256: metadata.sha256,
  };
}

export async function sendWhatsAppMessage(input: SendWhatsAppMessageInput): Promise<void> {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    console.warn("WhatsApp credentials are missing; skipping outbound message.", {
      toPhone: input.toPhone,
    });
    return;
  }

  const endpoint = `https://graph.facebook.com/v17.0/${phoneNumberId}/messages`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: input.toPhone,
      type: "text",
      text: { body: input.messageBody },
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`WhatsApp API error ${response.status}: ${errorBody}`);
  }
}
