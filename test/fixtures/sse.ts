export interface SSEMessage {
  event?: string;
  data?: unknown;
  rawData?: string;
}

export interface ParsedSSEEvent {
  event: string;
  data: unknown;
}

export function encodeSSEMessage(message: SSEMessage): string {
  let out = "";
  if (message.event) {
    out += `event: ${message.event}\n`;
  }

  if (message.rawData !== undefined) {
    out += `data: ${message.rawData}\n\n`;
    return out;
  }

  out += `data: ${JSON.stringify(message.data)}\n\n`;
  return out;
}

export function createSSEText(messages: SSEMessage[]): string {
  return messages.map(encodeSSEMessage).join("");
}

export function createSSEStream(
  messages: SSEMessage[],
  chunkSize = 0
): ReadableStream<Uint8Array> {
  const text = createSSEText(messages);
  const encoder = new TextEncoder();

  if (chunkSize <= 0) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(text));
        controller.close();
      },
    });
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < text.length; i += chunkSize) {
        controller.enqueue(encoder.encode(text.slice(i, i + chunkSize)));
      }
      controller.close();
    },
  });
}

export function parseSSEOutput(output: string): ParsedSSEEvent[] {
  const events = output.split("\n\n").filter((chunk) => chunk.trim().length > 0);
  const parsed: ParsedSSEEvent[] = [];

  for (const eventText of events) {
    const lines = eventText.split("\n");
    let event = "message";
    let dataLine = "";

    for (const line of lines) {
      if (line.startsWith("event: ")) {
        event = line.slice(7).trim();
      }
      if (line.startsWith("data: ")) {
        dataLine = line.slice(6);
      }
    }

    if (!dataLine) {
      continue;
    }

    try {
      parsed.push({ event, data: JSON.parse(dataLine) });
    } catch {
      parsed.push({ event, data: dataLine });
    }
  }

  return parsed;
}
