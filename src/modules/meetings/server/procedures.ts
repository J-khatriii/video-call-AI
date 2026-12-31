import z from "zod";
import { db } from "@/db";
import { agents, meetings, user } from "@/db/schema";
import { createTRPCRouter, premiumProcedure, protectedProcedure } from "@/trpc/init";
import { and, count, desc, eq, getTableColumns, ilike, inArray, sql } from "drizzle-orm";
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, MIN_PAGE_SIZE } from "@/constants";
import { TRPCError } from "@trpc/server";
import { meetingsInsertSchema, meetingsUpdateShema } from "../schemas";
import { MeetingStatus, StreamTranscriptionItem } from "../types";
import JSONL from "jsonl-parse-stringify";

import { streamVideo } from "@/lib/stream-video";
import { generatedAvatarUrl } from "@/lib/avatar";
import { streamChat } from "@/lib/stream-chat";

const createStreamCall = async (
    meetingId: string,
    meetingName: string,
    createdById: string,
) => {
    const call = streamVideo.video.call("default", meetingId);

    await call.create({
        data: {
            created_by_id: createdById,
            custom: {
                meetingId,
                meetingName,
            },
            settings_override: {
                transcription: {
                    language: "en",
                    mode: "auto-on",
                    closed_caption_mode: "auto-on",
                },
                recording: {
                    mode: "auto-on",
                    quality: "1080p",
                },
            },
        },
    });
};

export const meetingsRouter = createTRPCRouter({
    generateChatToken: protectedProcedure.mutation(async ({ ctx }) => {
        const token = streamChat.createToken(ctx.auth.user.id);
        await streamChat.upsertUser({
            id: ctx.auth.user.id,
            role: "admin",
        });
        return token;
    }),
    
    getTranscript: protectedProcedure
        .input(z.object({ id: z.string() }))
        .query(async ({ input, ctx }) => {
            const [existingMeeting] = await db
            .select()
            .from(meetings)
            .where(
                and(
                    eq(meetings.id, input.id),
                    eq(meetings.userId, ctx.auth.user.id)
                )
            );

        if(!existingMeeting){
            throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
        }

        if(!existingMeeting.transcriptUrl){
            return [];
        }

        const transcript = await fetch(existingMeeting.transcriptUrl)
            .then((res) => res.text())
            .then((text) => JSONL.parse<StreamTranscriptionItem>(text))
            .catch(() => {
                return [];
            });

        const speakerIds = [
            ...new Set(transcript.map((item) => item.speaker_id)),
        ]

        const userSpeakers = await db
            .select()
            .from(user)
            .where(inArray(user.id, speakerIds))
            .then((users) => 
                users.map((user) => ({
                    ...user,
                    image:
                    user.image ??
                    generatedAvatarUrl({ seed: user.name, variant: "initials"}),
                }))   
            )

        const agentSpeakers = await db
            .select()
            .from(agents)
            .where(inArray(agents.id, speakerIds))
            .then((agents) => 
                agents.map((agent) => ({
                    ...agent,
                    image:
                    generatedAvatarUrl({ seed: agent.name, variant: "botttsNeutral"}),
                }))   
            )

        const speakers = [...userSpeakers, ...agentSpeakers];

        const transcriptWithSpeakers = transcript.map((item) => {
            const speaker = speakers.find(
                (speaker) => speaker.id === item.speaker_id
            );

            if(!speaker) {
                return {
                    ...item,
                    user: {
                        name: "Unknown",
                        image: generatedAvatarUrl({ seed: "Unknown", variant: "initials"}),
                    },
                }
            }

            return {
                ...item,
                user: {
                    name: speaker.name,
                    image: speaker.image,
                },
            }
        })

        return transcriptWithSpeakers;
        }), 
    generateToken: protectedProcedure.mutation(async ({ ctx }) => {
        await streamVideo.upsertUsers([
            {
                id: ctx.auth.user.id,
                name: ctx.auth.user.name,
                role: "admin",
                image:
                    ctx.auth.user.image ??
                    generatedAvatarUrl({ seed: ctx.auth.user.name, variant: "initials" }),
            },
        ])

        const expirationTime = Math.floor(Date.now() / 1000) + 3600; // 1 hour
        const issuedAt = Math.floor(Date.now() / 1000) - 60;

        const token = streamVideo.generateUserToken({
            user_id: ctx.auth.user.id,
            exp: expirationTime,
            iat: issuedAt,
        })

        return token;
    }),
    remove: protectedProcedure
         .input(z.object({ id: z.string() }))
         .mutation(async ({ ctx, input }) => {
            const [removedMeeting] = await db
             .delete(meetings)
             .where(
                and(
                    eq(meetings.id, input.id),
                    eq(meetings.userId, ctx.auth.user.id),
                )
             )
             .returning()
    
             if(!removedMeeting){
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Meeting not found",
                })
             }
            return removedMeeting;
    
         }),
    update: protectedProcedure
         .input(meetingsUpdateShema)
         .mutation(async ({ ctx, input }) => {
            const [updatedMeeting] = await db
             .update(meetings)
             .set(input)
             .where(
                and(
                    eq(meetings.id, input.id),
                    eq(meetings.userId, ctx.auth.user.id),
                )
             )
             .returning()
    
             if(!updatedMeeting){
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Meeting not found",
                })
             }
            return updatedMeeting;
    
         }),
    create: premiumProcedure("meetings")
            .input(meetingsInsertSchema)
            .mutation(async ({input, ctx}) => {
                const [createdMeeting] = await db
                .insert(meetings)
                .values({
                    ...input,
                    userId: ctx.auth.user.id,
                })
                .returning();

            await createStreamCall(
                createdMeeting.id,
                createdMeeting.name,
                ctx.auth.user.id,
            );

            const [exitingAgent] = await db
                .select()
                .from(agents)
                .where(and(eq(agents.id, createdMeeting.agentId)))

            if(!exitingAgent){
                throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
            }

            await streamVideo.upsertUsers([
                {
                    id: exitingAgent.id,
                    name: exitingAgent.name,
                    role: "user",
                    image: generatedAvatarUrl({ seed: exitingAgent.name, variant: "botttsNeutral"})
                }
            ])

            return createdMeeting
            }),

    getOne: protectedProcedure
    .input(z.object({id: z.string()}))
    .query(async ({ input, ctx }) => {
        const [exitingMeeting] = await db
            .select({
                ...getTableColumns(meetings),
                agent: agents,
                duration: sql<number>`EXTRACT(EPOCH FROM (ended_at - started_at))`.as("duration"),
            })
            .from(meetings)
            .innerJoin(agents, eq(meetings.agentId, agents.id))
            .where(
                and(
                    eq(meetings.id, input.id),
                    eq(meetings.userId, ctx.auth.user.id),
                )
            )

        if(!exitingMeeting){
            throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
        }

    return exitingMeeting;
    }),

    getMany: protectedProcedure
        .input(
            z.object({
                page: z.number().default(DEFAULT_PAGE),
                pageSize: z
                    .number()
                    .min(MIN_PAGE_SIZE)
                    .max(MAX_PAGE_SIZE)
                    .default(DEFAULT_PAGE_SIZE),
                search: z.string().nullish(),
                agentId: z.string().nullish(),
                status: z
                 .enum([
                    MeetingStatus.Upcoming,
                    MeetingStatus.Active,
                    MeetingStatus.Completed,
                    MeetingStatus.Processing,
                    MeetingStatus.Cancelled,
                 ])
                 .nullish(),
        }))

        .query(async ( {ctx, input } ) => {
            const { search, page, pageSize, status, agentId } = input;
            const data = await db
                .select({
                    ...getTableColumns(meetings),
                    agent: agents,
                    duration: sql<number>`EXTRACT(EPOCH FROM (ended_at - started_at))`.as("duration"),
                })
                .from(meetings)
                .innerJoin(agents, eq(meetings.agentId, agents.id))
                .where(
                    and(
                        eq(meetings.userId, ctx.auth.user.id),
                        search ? ilike(meetings.name, `%${search}%`) : undefined,
                        status ? eq(meetings.status, status) : undefined,
                        agentId ? eq(meetings.agentId, agentId) : undefined,
                    )
                )
                .orderBy(desc(meetings.createdAt), desc(meetings.id))
                .limit(pageSize)
                .offset((page-1)*pageSize)

            const [total] = await db
                .select({ count: count()})
                .from(meetings)
                .innerJoin(agents, eq(meetings.agentId, agents.id))
                .where(
                    and(
                       eq(meetings.userId, ctx.auth.user.id),
                        search ? ilike(meetings.name, `%${search}%`) : undefined,
                        status ? eq(meetings.status, status) : undefined,
                        agentId ? eq(meetings.agentId, agentId) : undefined, 
                    )
                )
            
            const totalPages = Math.ceil(total.count / pageSize);

        //await new Promise((resolve) => setTimeout(resolve, 5000));
        //  throw new TRPCError({code: "BAD_REQUEST"});
        return {
            items: data,
            total: total.count,
            totalPages,
        }
    }),
});
