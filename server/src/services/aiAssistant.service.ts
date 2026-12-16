import { config } from "../config.js";
import { logger } from "../logger.js";
import { readCurrentDocumentState } from "./documentVersions.service.js";
import {
  firstSentence,
  paragraphsFromYDoc,
  splitSentences,
} from "./documentText.service.js";
import * as Y from "yjs";

export type AssistantSuggestion = { text: string; reason: string };

async function readCurrentParagraphs(documentId: string): Promise<string[]> {
  const state = await readCurrentDocumentState(documentId);
  if (!state) return [];
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return paragraphsFromYDoc(doc);
  } catch {
    return [];
  } finally {
    doc.destroy();
  }
}

export function localSummary(paragraphs: string[]): string {
  const sentences: string[] = [];
  let length = 0;
  for (const paragraph of paragraphs) {
    const sentence = firstSentence(paragraph);
    if (!sentence) continue;
    sentences.push(sentence);
    length += sentence.length;
    if (length >= 600) break;
  }
  const summary = sentences.join(" ");
  return summary.length > 650 ? `${summary.slice(0, 650)}…` : summary;
}

export function localSuggestions(paragraphs: string[]): AssistantSuggestion[] {
  const suggestions: AssistantSuggestion[] = [];
  const seen = new Set<string>();

  const push = (text: string, reason: string) => {
    const trimmed = text.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    suggestions.push({ text: trimmed, reason });
  };

  paragraphs.forEach((paragraph, index) => {
    const text = paragraph.trim();
    if (!text) return;

    if (/^todo\b/i.test(text)) {
      push(`Follow up: ${text.replace(/^todo\s*:?\s*/i, "")}`, "Open todo found");
    }
    if (index === 0 && text.length <= 60 && !/[.!?]$/.test(text)) {
      push(text.replace(/\b\w/g, (letter) => letter.toUpperCase()), "Reads like a heading — title case");
    }
    for (const sentence of splitSentences(text)) {
      if (!/[.!?]["')\]]*$/.test(sentence)) {
        push(`${sentence}.`, "Missing ending punctuation");
      }
      if (sentence.length > 220) {
        push(
          `Consider splitting: “${sentence.slice(0, 120)}…”`,
          "Very long sentence",
        );
      }
    }
    if (text.length > 400) {
      push(
        `Key point: ${firstSentence(text)}`,
        "Long paragraph — a key-point line up front helps scanners",
      );
    }
  });

  return suggestions.slice(0, 6);
}

async function geminiAssistant(
  paragraphs: string[],
): Promise<{ summary: string; suggestions: AssistantSuggestion[] } | null> {
  const apiKey = config.geminiApiKey;
  if (!apiKey) return null;

  const documentText = paragraphs.filter(Boolean).join("\n\n");
  if (!documentText) return null;

  const prompt = [
    "You are an editing assistant inside a collaborative document app.",
    'Reply with JSON only, shape: {"summary": string, "suggestions": [{"text": string, "reason": string}]}.',
    "Summary: 2-4 sentences answering what the document says and what may be missing.",
    "Suggestions: at most 5 short, concrete improvements or follow-up lines the author can insert.",
    "",
    "Document:",
    documentText,
  ].join("\n");

  // Gemini intermittently answers 503 UNAVAILABLE ("model experiencing
  // high demand") and 429s under quota spikes. Both are temporary, so
  // retry with backoff inside the same request before falling back to
  // local analysis; other statuses (bad key/model) fail immediately.
  const backoffMs = [800, 2400];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            // No temperature: Gemini 3.x deprecates sampling parameters
            // (supplied values are ignored today and rejected later).
            generationConfig: { responseMimeType: "application/json" },
          }),
        },
      );
      if (!response.ok) {
        // Google's error body names the reason (invalid key, quota, model);
        // log a bounded slice so the cause is visible in host logs without
        // ever logging the key itself.
        const detail = (await response.text().catch(() => "")).slice(0, 400);
        const retryable = response.status === 429 || response.status === 503;
        if (retryable && attempt < 3) {
          logger.warn("Gemini assistant request retrying after temporary failure", {
            status: response.status,
            model: config.geminiModel,
            attempt,
            detail,
          });
          await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt - 1] ?? 2400));
          continue;
        }
        logger.error("Gemini assistant request failed", {
          status: response.status,
          model: config.geminiModel,
          detail,
        });
        return null;
      }
      const body = (await response.json()) as {
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
      };
      // Thinking-capable models may emit thought parts before the answer;
      // concatenate only the visible text parts.
      const parts = body.candidates?.[0]?.content?.parts ?? [];
      const raw = parts.filter((part) => !part.thought).map((part) => part.text ?? "").join("");
      const parsed = JSON.parse(raw) as {
        summary?: unknown;
        suggestions?: unknown;
      };
      if (typeof parsed.summary !== "string") {
        logger.warn("Gemini assistant returned no summary field", { rawLength: raw.length });
        return null;
      }
      const suggestions: AssistantSuggestion[] = Array.isArray(parsed.suggestions)
        ? parsed.suggestions
            .filter(
              (entry): entry is { text: string; reason: string } =>
                typeof entry === "object" &&
                entry !== null &&
                typeof (entry as { text?: unknown }).text === "string" &&
                typeof (entry as { reason?: unknown }).reason === "string",
            )
            .slice(0, 5)
            .map((entry) => ({ text: entry.text.trim(), reason: entry.reason.trim() }))
            .filter((entry) => entry.text.length > 0)
        : [];
      return { summary: parsed.summary.trim(), suggestions };
    } catch (error) {
      if (attempt < 3) {
        logger.warn("Gemini assistant request retrying after error", {
          attempt,
          reason: error instanceof Error ? error.message : "unknown_error",
        });
        await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt - 1] ?? 2400));
        continue;
      }
      logger.error("Gemini assistant failed, falling back to local analysis", {
        reason: error instanceof Error ? error.message : "unknown_error",
      });
      return null;
    }
  }
  return null;
}

/**
 * Assistant analysis with an honest provider label: real Gemini when
 * GEMINI_API_KEY is configured, deterministic local analysis otherwise.
 */
export async function analyseDocument(documentId: string) {
  const paragraphs = await readCurrentParagraphs(documentId);
  const fromGemini = await geminiAssistant(paragraphs);
  if (fromGemini) {
    return { provider: "gemini" as const, ...fromGemini };
  }
  return {
    provider: "local" as const,
    summary: localSummary(paragraphs),
    suggestions: localSuggestions(paragraphs),
  };
}
