"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { useCall, useCallStateHooks } from "@stream-io/video-react-sdk";
import {
    ArrowUpIcon,
    CheckIcon,
    CopyIcon,
    DownloadIcon,
    HistoryIcon,
    Loader2Icon,
    PaperclipIcon,
    SparklesIcon,
    SquareIcon,
    Volume2Icon,
    VolumeXIcon,
    XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";

interface Step {
    icon: string;
    heading: string;
    points: string[];
}

type Item =
    | { kind: "explainer"; id: string; title: string; total: number; steps: Step[]; takeaway: string }
    | { kind: "document"; id: string; title: string; parts: string[]; total: number };

const QUICK_ACTIONS = [
    { label: "Summarize meeting", text: "Summarise this meeting so far in short bullet points." },
    { label: "Action items", text: "List the action items from this meeting, with owners if they were named." },
];

const MAX_FILES = 3;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const ACCEPT = "image/png,image/jpeg,image/webp,application/pdf,text/*,.md,.csv,.json,.ts,.tsx,.js,.py,.sql,.log";
// Scrolls without showing a scrollbar
const NO_SCROLLBAR = "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

const readBase64 = (file: File) =>
    new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });

// Plain text of an item, used for copy and download
const asText = (item: Item) => {
    if (item.kind === "document") return item.parts.join("");

    const steps = item.steps.map(
        (step, index) => `## ${index + 1}. ${step.heading}\n${step.points.map((point) => `- ${point}`).join("\n")}`,
    );

    return [`# ${item.title}`, ...steps, item.takeaway].join("\n\n");
};

// Side panel for the AI: typed requests, quick actions, and everything it has produced
export const AiPanel = () => {
    const call = useCall();
    const [items, setItems] = useState<Item[]>([]);
    const [selected, setSelected] = useState("");
    const [open, setOpen] = useState(false);
    const [input, setInput] = useState("");
    const [files, setFiles] = useState<string[]>([]);
    const [speak, setSpeak] = useState(true);
    const [uploading, setUploading] = useState(false);
    const picker = useRef<HTMLInputElement>(null);
    const { useParticipants } = useCallStateHooks();
    const agentSpeaking = useParticipants().some((participant) => !participant.isLocalParticipant && participant.isSpeaking);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [copied, setCopied] = useState("");
    const latest = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!call) return;

        return call.on("custom", (event) => {
            const data = event.custom;
            if (data?.type !== "screen") return;

            // A new item opens the panel and takes focus
            if (data.action === "explainer" || (data.action === "document" && data.part === 0)) {
                setSelected(data.id);
                setOpen(true);
                setCopied("");
            }

            setItems((current) => {
                const existing = current.find((item) => item.id === data.id);
                let next: Item | undefined = existing;

                if (data.action === "explainer") {
                    next = { kind: "explainer", id: data.id, title: data.title, total: data.total, steps: [], takeaway: "" };
                } else if (data.action === "document") {
                    const parts = existing?.kind === "document" ? [...existing.parts] : [];
                    parts[data.part] = data.text;
                    next = { kind: "document", id: data.id, title: data.title, parts, total: data.parts };
                } else if (existing?.kind === "explainer") {
                    if (data.action === "done") {
                        next = { ...existing, takeaway: data.takeaway };
                    } else {
                        const steps = [...existing.steps];
                        steps[data.index] = { icon: data.icon, heading: data.heading, points: data.points };
                        next = { ...existing, steps };
                    }
                }

                if (!next) return current;
                const updated = next;

                return existing
                    ? current.map((item) => (item.id === updated.id ? updated : item))
                    : [...current, updated];
            });
        });
    }, [call]);

    const item = items.find((entry) => entry.id === selected) ?? items[items.length - 1];

    useEffect(() => {
        if (item?.kind === "explainer") {
            latest.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    }, [item]);

    // Returns true when the request succeeded
    const request = async (body: Record<string, unknown>) => {
        if (!call) return false;
        setError("");

        try {
            const res = await fetch("/api/agent", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ meetingId: call.id, ...body }),
            });
            if (res.ok) return true;

            const result = await res.json().catch(() => null);
            setError(result?.error ?? "Something went wrong");
        } catch {
            setError("Could not reach the server");
        }

        return false;
    };

    const ask = async (text: string) => {
        if (busy || !text.trim()) return;

        setBusy(true);
        setInput("");
        const ok = await request({ kind: "ask", text, speak });
        // Give the question back if it failed, so it isn't lost
        if (!ok) setInput(text);
        setBusy(false);
    };

    const stop = () => request({ kind: "stop" });

    const attach = async (list: FileList | null) => {
        const chosen = Array.from(list ?? []);
        if (picker.current) picker.current.value = "";

        setUploading(true);
        let count = files.length;

        for (const file of chosen) {
            if (count >= MAX_FILES || file.size > MAX_FILE_BYTES) {
                setError(`Attach up to ${MAX_FILES} files of 4 MB or less each`);
                break;
            }

            const ok = await request({
                kind: "attach",
                file: { name: file.name, type: file.type, data: await readBase64(file) },
            });

            if (!ok) break;
            count += 1;
            const name = file.name.slice(0, 80);
            setFiles((current) => [...current.filter((entry) => entry !== name), name]);
        }

        setUploading(false);
    };

    const detach = async (name: string) => {
        if (await request({ kind: "detach", text: name })) {
            setFiles((current) => current.filter((entry) => entry !== name));
        }
    };

    const submit = (event: FormEvent) => {
        event.preventDefault();
        ask(input);
    };

    const download = (entry: Item) => {
        const url = URL.createObjectURL(new Blob([asText(entry)], { type: "text/markdown" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${entry.title.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 40) || "notes"}.md`;
        link.click();
        URL.revokeObjectURL(url);
    };

    if (!open) {
        return (
            <Button onClick={() => setOpen(true)} className="absolute right-0 top-2 z-10">
                <SparklesIcon />
                AI assistant{items.length > 0 && ` (${items.length})`}
            </Button>
        );
    }

    return (
        <aside className="absolute inset-0 z-10 flex min-h-0 flex-col overflow-hidden rounded-lg bg-background text-foreground shadow-sm md:static md:w-[420px] md:shrink-0">
            <style>{`
                @keyframes screen-in { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
            `}</style>

            <div className="flex items-center gap-1 border-b px-4 py-2">
                <SparklesIcon className="size-4 text-primary" />
                <h3 className="mr-auto pl-1 text-sm font-medium">AI assistant</h3>

                {items.length > 1 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label="History" title="History">
                                <HistoryIcon />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className={`max-h-72 w-64 ${NO_SCROLLBAR}`}>
                            {[...items].reverse().map((entry) => (
                                <DropdownMenuItem key={entry.id} onSelect={() => setSelected(entry.id)}>
                                    <span className="truncate">{entry.title}</span>
                                    {entry.id === item?.id && <CheckIcon className="ml-auto" />}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}

                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={speak ? "Turn voice replies off" : "Turn voice replies on"}
                    title={speak ? "Voice replies on" : "Voice replies off"}
                    onClick={() => {
                        if (speak && agentSpeaking) stop();
                        setSpeak(!speak);
                    }}
                >
                    {speak ? <Volume2Icon /> : <VolumeXIcon />}
                </Button>
                <Button variant="ghost" size="icon" aria-label="Close panel" title="Close" onClick={() => setOpen(false)}>
                    <XIcon />
                </Button>
            </div>

            <div className={`min-h-0 flex-1 overflow-y-auto p-4 ${NO_SCROLLBAR}`}>
                {!item && (
                    <p className="text-sm text-muted-foreground">
                        Ask out loud or type below. Attach an image, PDF or text file to ask about it.
                        Say &quot;show me&quot; for a visual explainer.
                    </p>
                )}

                {item && (
                    <>
                        <div className="mb-3 flex items-start justify-between gap-2">
                            <h4 className="pt-1.5 text-sm font-medium">{item.title}</h4>
                            <div className="flex shrink-0 gap-1">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label="Copy"
                                    title="Copy"
                                    onClick={() => navigator.clipboard.writeText(asText(item)).then(() => setCopied(item.id))}
                                >
                                    {copied === item.id ? <CheckIcon /> : <CopyIcon />}
                                </Button>
                                <Button variant="ghost" size="icon" aria-label="Download" title="Download" onClick={() => download(item)}>
                                    <DownloadIcon />
                                </Button>
                            </div>
                        </div>

                        {item.kind === "document" ? (
                            <div className="space-y-3 text-sm leading-relaxed [&_a]:underline [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_p]:whitespace-pre-line [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_code]:font-mono [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-sidebar [&_pre]:p-3 [&_pre]:text-white">
                                <Markdown>{item.parts.join("")}</Markdown>
                                {item.parts.filter(Boolean).length < item.total && <p className="text-muted-foreground">Loading...</p>}
                            </div>
                        ) : (
                            <>
                                <div className="mb-4 flex gap-1.5">
                                    {Array.from({ length: item.total }, (_, index) => (
                                        <div
                                            key={index}
                                            className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${index < item.steps.length ? "bg-primary" : "bg-muted"}`}
                                        />
                                    ))}
                                </div>

                                {item.steps.map((step, index) => (
                                    <div
                                        key={`${item.id}-${index}`}
                                        ref={index === item.steps.length - 1 ? latest : null}
                                        className={`mb-3 flex gap-3 rounded-lg border p-3 ${!item.takeaway && index === item.steps.length - 1 ? "border-primary bg-primary/10" : "bg-background"}`}
                                        style={{ animation: "screen-in 0.5s ease-out both" }}
                                    >
                                        <span className="text-2xl">{step.icon}</span>
                                        <div>
                                            <p className="font-semibold">{step.heading}</p>
                                            <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                                                {step.points.map((point, number) => (
                                                    <li key={number} style={{ animation: `screen-in 0.5s ease-out ${0.4 + number * 0.8}s both` }}>
                                                        {point}
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    </div>
                                ))}

                                {item.takeaway && (
                                    <div className="rounded-lg bg-primary p-3 text-sm font-medium text-primary-foreground">{item.takeaway}</div>
                                )}
                            </>
                        )}
                    </>
                )}
            </div>

            <div className="space-y-2 border-t p-3">
                <div className="flex flex-wrap gap-2">
                    {QUICK_ACTIONS.map((action) => (
                        <Button
                            key={action.label}
                            variant="outline"
                            size="sm"
                            className="rounded-full"
                            disabled={busy}
                            onClick={() => ask(action.text)}
                        >
                            {action.label}
                        </Button>
                    ))}
                </div>

                {files.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                        {files.map((name) => (
                            <span key={name} className="flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
                                <PaperclipIcon className="size-3 shrink-0" />
                                <span className="truncate">{name}</span>
                                <button type="button" aria-label={`Remove ${name}`} onClick={() => detach(name)}>
                                    <XIcon className="size-3" />
                                </button>
                            </span>
                        ))}
                    </div>
                )}

                {error && <p className="text-xs text-destructive">{error}</p>}

                <form onSubmit={submit} className="rounded-lg border p-2 focus-within:ring-2 focus-within:ring-ring/50">
                    <Textarea
                        value={input}
                        onChange={(event) => setInput(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                ask(input);
                            }
                        }}
                        maxLength={2000}
                        rows={2}
                        placeholder="Ask anything..."
                        className={`max-h-32 min-h-10 resize-none border-0 p-1 shadow-none focus-visible:ring-0 ${NO_SCROLLBAR}`}
                    />
                    <div className="flex items-center justify-between">
                        <input ref={picker} type="file" multiple hidden accept={ACCEPT} onChange={(event) => attach(event.target.files)} />
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="Attach files"
                            title="Attach image, PDF or text file"
                            disabled={uploading}
                            onClick={() => picker.current?.click()}
                        >
                            {uploading ? <Loader2Icon className="animate-spin" /> : <PaperclipIcon />}
                        </Button>

                        {busy || agentSpeaking ? (
                            <Button type="button" variant="destructive" size="sm" onClick={stop}>
                                <SquareIcon />
                                Stop
                            </Button>
                        ) : (
                            <Button type="submit" size="icon" aria-label="Send" disabled={!input.trim()}>
                                <ArrowUpIcon />
                            </Button>
                        )}
                    </div>
                </form>
            </div>
        </aside>
    );
};