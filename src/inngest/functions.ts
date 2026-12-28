import JSONL from "jsonl-parse-stringify";

import { inngest } from "./client";
import { StreamTranscriptionItem } from "@/modules/meetings/types";
import { generateGeminiText } from "@/lib/gemini";

import { db } from "@/db";
import { agents, meetings, user } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";

const summarizerInstructions = `
  You are an expert summarizer. Write readable, concise, simple content based only on the meeting transcript.

  Use this markdown structure:

  ### Overview
  Provide a detailed, engaging summary of the session's content. Focus on major topics, workflows, and key takeaways. Use full sentences.

  ### Notes
  Break down key content into thematic sections with timestamp ranges. Each section should summarize key points or actions in bullet format.
`.trim();

export const meetingsProcessing = inngest.createFunction(
  { id: "meetings/processing" },
  { event: "meetings/processing" },
  async ({ event, step }) => {
    const response = await step.run("fetch-transcript", async () => {
      return fetch(event.data.transcriptUrl).then((res) => res.text());
    });

    const transcript = await step.run("parse-transcript", async () => {
      return JSONL.parse<StreamTranscriptionItem>(response);
    });

    const transcriptWithSpeakers = await step.run("add-speakers", async () => {
      const speakerIds = [
        ...new Set(transcript.map((items) => items.speaker_id)),
      ];

      const userSpeakers = await db
        .select()
        .from(user)
        .where(inArray(user.id, speakerIds))
        .then((users) =>
          users.map((user) => ({
            ...user,
          })),
        );

      const agentSpeakers = await db
        .select()
        .from(agents)
        .where(inArray(agents.id, speakerIds))
        .then((agents) =>
          agents.map((agent) => ({
            ...user,
          })),
        );

      const speakers = [...userSpeakers, ...agentSpeakers];

      return transcript.map((item) => {
        const speaker = speakers.find(
          (speaker) => speaker.id === item.speaker_id,
        );

        if (!speaker) {
          return {
            ...item,
            user: {
              name: "Unknown",
            },
          };
        }

        return {
          ...item,
          user: {
            name: speaker.name,
          },
        };
      });
    });

    const summary = await generateGeminiText({
      systemInstruction: summarizerInstructions,
      messages: [
        {
          role: "user",
          text:
            "Summarize the following transcript:\n" +
            JSON.stringify(transcriptWithSpeakers),
        },
      ],
    });

    await step.run("save-summary", async () => [
      await db
        .update(meetings)
        .set({
          summary,
          status: "completed",
        })
        .where(eq(meetings.id, event.data.meetingId)),
    ]);
  },
);
