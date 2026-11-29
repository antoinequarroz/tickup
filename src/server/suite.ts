import "server-only";
import type { Issue, Project, ServerEvent, StatusCategory } from "@/lib/types";
import { getIssue, getProject, getStatus, getUser, listProjects } from "./db";
import { publish } from "./events";
import { notifyFromEvent } from "./notify";

/**
 * How TickUp talks to the rest of the suite.
 *
 * In:  the other tools call the REST API with "Authorization: Bearer <API_TOKEN>" (see README).
 * Out: every change is pushed live to open TickUp tabs (Server-Sent Events) and, when
 *      SUITE_WEBHOOK_URL is set, posted as JSON to that address so Lamio, Hermes or a script
 *      can react (post in a channel, notify someone, sync a calendar…).
 *
 * Each event carries, besides its raw `data`, what a chat needs to show it without knowing TickUp:
 * the project, who did it, a link, and `text`, a ready-made sentence ("Ana a terminé WEB-12 · …"),
 * null when the change is not worth a message (a description edited, a ticket reordered…).
 */
export type SuiteEvent =
  | "project.created"
  | "project.updated"
  | "project.deleted"
  | "issue.created"
  | "issue.updated"
  | "issue.deleted"
  | "issue.commented"
  | "comment.updated"
  | "epic.created"
  | "epic.updated"
  | "epic.deleted"
  /** Sent by « Synchroniser » (Suite page): every project, so the other tool can catch up. */
  | "projects.sync";

export const SUITE_EVENTS: SuiteEvent[] = ["project.created", "project.updated", "project.deleted", "issue.created", "issue.updated", "issue.deleted", "issue.commented", "comment.updated", "epic.created", "epic.updated", "epic.deleted", "projects.sync"];

/** A project as the other tools see it. `url` is null without APP_URL. */
export type SuiteProject = { id: string; key: string; name: string; archived: boolean; url: string | null };

export type SuiteMessage = {
  source: "tickup";
  event: SuiteEvent;
  at: string;
  appUrl: string | null;
  project: SuiteProject | null;
  /** Who made the change: a person or an AI agent. Null for GitHub or unknown. */
  actor: { id: string; name: string } | null;
  /** The ticket (or the project) in TickUp. */
  url: string | null;
  /** One message for a chat, in French, plain text. Null: nothing worth saying. */
  text: string | null;
  data: Record<string, unknown>;
};

const validUrl = (value: string | undefined) => (value && /^https?:\/\//.test(value) ? value : undefined);
const appBase = () => validUrl(process.env.APP_URL)?.replace(/\/+$/, "") ?? null;
const webhookUrl = () => validUrl(process.env.SUITE_WEBHOOK_URL);

const projectUrl = (key: string) => {
  const base = appBase();
  return base ? `${base}/p/${key}` : null;
};
const issueUrl = (key: string, ref: string) => {
  const base = appBase();
  return base ? `${base}/p/${key}?issue=${encodeURIComponent(ref)}` : null;
};

const toSuiteProject = (p: Pick<Project, "id" | "key" | "name" | "archived">): SuiteProject => ({ id: p.id, key: p.key, name: p.name, archived: !!p.archived, url: projectUrl(p.key) });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The project an event is about. A deleted project is no longer in the base: its copy in the event serves. */
function projectOf(event: SuiteEvent, data: Record<string, unknown>): SuiteProject | null {
  if (isObj(data.project) && typeof data.project.id === "string") {
    const found = getProject(data.project.id);
    if (found) return toSuiteProject(found);
    const p = data.project as Partial<Project>;
    return event === "project.deleted" && p.key && p.name ? toSuiteProject({ id: p.id!, key: p.key, name: p.name, archived: !!p.archived }) : null;
  }
  const holder = isObj(data.issue) ? data.issue : isObj(data.epic) ? data.epic : null;
  if (!holder) return null;
  const projectId = typeof holder.projectId === "string" ? holder.projectId : typeof holder.id === "string" && isObj(data.issue) ? getIssue(holder.id)?.projectId : undefined;
  const found = projectId ? getProject(projectId) : null;
  return found ? toSuiteProject(found) : null;
}

const ICON: Record<StatusCategory, string> = { backlog: "📥", todo: "📋", active: "▶️", review: "👀", done: "✅", canceled: "❌" };

/** A comment on one line, without the bold marks, short enough for a chat. */
export function excerpt(body: string, max = 280): string {
  const flat = body.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const nameOf = (id: unknown) => (typeof id === "string" ? (getUser(id)?.name ?? null) : null);

/** What changed on a ticket, in a sentence: its status first, then who it is assigned to. Null for the other fields. */
function updatedText(issue: Issue, data: Record<string, unknown>, who: string | null, actorId: string | null): string | null {
  const t = `${issue.ref} · ${issue.title}`;
  const changed = Array.isArray(data.changed) ? data.changed : [];
  const previous = isObj(data.previous) ? data.previous : {};
  const lines: string[] = [];

  // Saving the same value again (a picker, an agent's repeated call) changes nothing.
  if (changed.includes("statusId") && previous.statusId !== issue.statusId) {
    const to = getStatus(issue.statusId);
    const from = typeof previous.statusId === "string" ? getStatus(previous.statusId) : null;
    // From « Terminé » to « Livré », the ticket was already finished: that is a move.
    const already = !!to && from?.category === to.category;
    if (to?.category === "done" && !already) lines.push(who ? `✅ ${who} a terminé ${t}` : `✅ ${t} est terminé`);
    else if (to?.category === "canceled" && !already) lines.push(who ? `❌ ${who} a annulé ${t}` : `❌ ${t} est annulé`);
    else if (to) {
      const move = from ? `de « ${from.name} » à « ${to.name} »` : `en « ${to.name} »`;
      lines.push(who ? `${ICON[to.category]} ${who} a passé ${t} ${move}` : `${ICON[to.category]} ${t} est passé ${move}`);
    }
  }

  if (changed.includes("assigneeId") && (previous.assigneeId ?? null) !== issue.assigneeId) {
    const to = nameOf(issue.assigneeId);
    const from = nameOf(previous.assigneeId);
    if (lines.length) lines.push(to ? `Attribué à ${to}.` : "Attribué à personne.");
    else if (to && issue.assigneeId === actorId && who) lines.push(`👤 ${who} a pris ${t}`);
    else if (to) lines.push(who ? `👤 ${who} a attribué ${t} à ${to}` : `👤 ${t} est attribué à ${to}`);
    else lines.push(who ? `👤 ${who} a retiré ${from ?? "la personne attribuée"} de ${t}` : `👤 ${t} n'est plus attribué`);
  }
  return lines.length ? lines.join("\n") : null;
}

/** The sentence a chat shows for this event, link included. Null when it is not worth a message. */
function describe(event: SuiteEvent, data: Record<string, unknown>, who: string | null, actorId: string | null, project: SuiteProject | null, url: string | null): string | null {
  const withLink = (text: string | null) => (text && url ? `${text}\n${url}` : text);
  if (event === "project.created" && project) return withLink(who ? `📁 ${who} a créé le projet ${project.name} (${project.key})` : `📁 Nouveau projet ${project.name} (${project.key})`);
  if (event === "project.deleted" && project) return who ? `🗑️ ${who} a supprimé le projet ${project.name} (${project.key})` : `🗑️ Le projet ${project.name} (${project.key}) a été supprimé`;
  if (!isObj(data.issue)) return null;
  const issue = data.issue as unknown as Issue;
  const t = `${str(issue.ref)} · ${str(issue.title)}`;
  switch (event) {
    case "issue.created": {
      const parent = issue.parentId ? getIssue(issue.parentId) : null;
      const assignee = issue.assigneeId && issue.assigneeId !== actorId ? nameOf(issue.assigneeId) : null;
      const line = who ? `🆕 ${who} a créé ${t}` : `🆕 Nouveau ticket ${t}`;
      return withLink(`${line}${parent ? ` (sous-ticket de ${parent.ref})` : ""}${assignee ? `\nAttribué à ${assignee}.` : ""}`);
    }
    case "issue.updated":
      return withLink(updatedText(issue, data, who, actorId));
    case "issue.commented": {
      const body = isObj(data.comment) ? str(data.comment.body) : "";
      const quote = excerpt(body);
      return withLink(`💬 ${who ?? "Quelqu'un"} a commenté ${t}${quote ? `\n« ${quote} »` : ""}`);
    }
    case "issue.deleted":
      return who ? `🗑️ ${who} a supprimé ${t}` : `🗑️ ${t} a été supprimé`;
    default:
      return null;
  }
}

/** The JSON posted to SUITE_WEBHOOK_URL. */
export function suiteMessage(event: SuiteEvent, data: Record<string, unknown>, actorId: string | null = null, at = new Date()): SuiteMessage {
  const base: SuiteMessage = { source: "tickup", event, at: at.toISOString(), appUrl: appBase(), project: null, actor: null, url: null, text: null, data };
  const actor = actorId ? getUser(actorId) : null;
  const project = projectOf(event, data);
  const issue = isObj(data.issue) ? data.issue : null;
  const deleted = event === "issue.deleted" || event === "project.deleted";
  const url = deleted || !project ? null : issue && typeof issue.ref === "string" ? issueUrl(project.key, issue.ref) : event.startsWith("project.") ? project.url : null;
  // GitHub moves tickets without anyone behind: it is named as the author.
  const who = actor?.name ?? (data.via === "github" ? "GitHub" : null);
  return { ...base, project, actor: actor ? { id: actor.id, name: actor.name } : null, url, text: describe(event, data, who, actorId, project, url) };
}

function post(url: string, message: SuiteMessage, timeoutMs: number) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "TickUp" };
  if (process.env.SUITE_WEBHOOK_TOKEN) headers.Authorization = `Bearer ${process.env.SUITE_WEBHOOK_TOKEN}`;
  return fetch(url, { method: "POST", headers, body: JSON.stringify(message), signal: AbortSignal.timeout(timeoutMs) });
}

/** `actorId`: who made the change (null: GitHub or unknown), so ticket events notify the right people. */
export function emit(live: ServerEvent, event: SuiteEvent, data: Record<string, unknown>, actorId: string | null = null) {
  publish(live, "all");
  if (event === "issue.created" || event === "issue.updated" || event === "issue.commented" || event === "comment.updated") notifyFromEvent(event, data, actorId);
  const url = webhookUrl();
  if (!url) return;
  let message: SuiteMessage;
  try {
    message = suiteMessage(event, data, actorId);
  } catch {
    // A sentence that cannot be written must not fail the save: the raw event still goes.
    message = { source: "tickup", event, at: new Date().toISOString(), appUrl: appBase(), project: null, actor: null, url: null, text: null, data };
  }
  // Fire and forget: a tool that is down must never slow TickUp down or make a save fail.
  try {
    post(url, message, 5000).catch(() => {});
  } catch {
    // An address fetch refuses outright (a malformed one) must not fail the save either.
  }
}

export type SyncResult = { ok: true; status: number; message: string | null } | { ok: false; error: string };

/**
 * « Synchroniser » (Suite page, admins): sends every project to SUITE_WEBHOOK_URL and waits for the
 * answer, so the other tool can catch up (Lamio creates the missing channels) and the admin sees
 * whether the link works. The other tool may answer { message } (or { error }) to say what it did.
 */
export async function syncSuite(actorId: string | null): Promise<SyncResult> {
  const url = webhookUrl();
  if (!url) return { ok: false, error: "Définis SUITE_WEBHOOK_URL dans .env, puis redémarre TickUp." };
  const message = suiteMessage("projects.sync", { projects: listProjects().map(toSuiteProject) }, actorId);
  try {
    const res = await post(url, message, 10_000);
    const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const said = (key: string) => (isObj(answer) && typeof answer[key] === "string" ? (answer[key] as string).slice(0, 300) : null);
    if (!res.ok) return { ok: false, error: `L'outil d'en face a répondu ${res.status}${said("error") ? ` : ${said("error")}` : ""}` };
    return { ok: true, status: res.status, message: said("message") };
  } catch {
    return { ok: false, error: "L'outil d'en face ne répond pas : adresse injoignable, ou pas de réponse en 10 secondes." };
  }
}
