import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as store from "./db";
import { emit, excerpt, suiteMessage, syncSuite } from "./suite";

vi.mock("./mail", () => ({ sendMail: vi.fn(), mailConfigured: () => false }));
vi.mock("./events", () => ({ publish: vi.fn(), subscribe: vi.fn() }));

const account = (n: string) => ({ email: `${n.toLowerCase().replace(/\s+/g, ".")}@exemple.ch`, name: n, salt: "s", hash: "h" });
const fetchMock = vi.fn();

beforeEach(() => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickup-suite-"));
  process.env.APP_URL = "https://tickup.test/";
  delete process.env.SUITE_WEBHOOK_URL;
  delete process.env.SUITE_WEBHOOK_TOKEN;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.APP_URL;
});

function setup() {
  const ana = store.createFirstUser(account("Ana Rossi"))!;
  const bob = store.createUser({ ...account("Bob Meier"), role: "member" })!;
  const project = store.createProject({ key: "WEB", name: "Site web", template: "software", leadId: ana.id })!;
  const statuses = store.listStatuses(project.id);
  const status = (c: string) => statuses.find((s) => s.category === c)!;
  const issue = store.createIssue(project.id, { title: "Page d'accueil" }, ana.id);
  return { ana, bob, project, status, issue };
}

/** The event the API sends after a PATCH: what changed, and what it was before. */
function updated(id: string, patch: store.IssuePatch, actorId: string | null, extra: Record<string, unknown> = {}) {
  const cur = store.getIssue(id)!;
  const issue = store.updateIssue(id, patch)!;
  const changed = Object.keys(patch);
  return suiteMessage("issue.updated", { issue, changed, previous: Object.fromEntries(changed.map((k) => [k, cur[k as keyof typeof cur]])), ...extra }, actorId);
}

const LINK = "https://tickup.test/p/WEB?issue=WEB-1";

describe("ce que la suite reçoit", () => {
  it("un ticket terminé : la phrase, le projet, l'auteur et le lien", () => {
    const { ana, project, status, issue } = setup();
    const m = updated(issue.id, { statusId: status("done").id }, ana.id);
    expect(m).toMatchObject({
      source: "tickup",
      event: "issue.updated",
      appUrl: "https://tickup.test",
      project: { id: project.id, key: "WEB", name: "Site web", archived: false, url: "https://tickup.test/p/WEB" },
      actor: { id: ana.id, name: "Ana Rossi" },
      url: LINK,
      text: `✅ Ana Rossi a terminé WEB-1 · Page d'accueil\n${LINK}`,
    });
    // The raw event stays as it was, for the tools that read it.
    expect(m.data).toMatchObject({ changed: ["statusId"], issue: { ref: "WEB-1" } });
  });

  it("un déplacement dit d'où et vers où, une annulation se dit", () => {
    const { ana, status, issue } = setup();
    expect(updated(issue.id, { statusId: status("active").id }, ana.id).text).toBe(`▶️ Ana Rossi a passé WEB-1 · Page d'accueil de « À faire » à « En cours »\n${LINK}`);
    expect(updated(issue.id, { statusId: status("review").id }, ana.id).text).toBe(`👀 Ana Rossi a passé WEB-1 · Page d'accueil de « En cours » à « En revue »\n${LINK}`);
    expect(updated(issue.id, { statusId: status("canceled").id }, ana.id).text).toBe(`❌ Ana Rossi a annulé WEB-1 · Page d'accueil\n${LINK}`);
  });

  it("d'un statut terminé à un autre : un déplacement, pas une seconde fin", () => {
    const { ana, bob, project, status, issue } = setup();
    const delivered = store.addStatus(project.id, "Livré", "done");
    expect(updated(issue.id, { statusId: status("done").id }, bob.id).text).toBe(`✅ Bob Meier a terminé WEB-1 · Page d'accueil\n${LINK}`);
    expect(updated(issue.id, { statusId: delivered }, ana.id).text).toBe(`✅ Ana Rossi a passé WEB-1 · Page d'accueil de « Terminé » à « Livré »\n${LINK}`);
    // Canceled after being finished is still news.
    expect(updated(issue.id, { statusId: status("canceled").id }, ana.id).text).toBe(`❌ Ana Rossi a annulé WEB-1 · Page d'accueil\n${LINK}`);
  });

  it("GitHub est nommé quand c'est lui qui termine", () => {
    const { status, issue } = setup();
    const m = updated(issue.id, { statusId: status("done").id }, null, { via: "github" });
    expect(m.actor).toBeNull();
    expect(m.text).toBe(`✅ GitHub a terminé WEB-1 · Page d'accueil\n${LINK}`);
  });

  it("rien à dire pour un champ secondaire, ni pour la même valeur enregistrée à nouveau", () => {
    const { ana, status, issue } = setup();
    expect(updated(issue.id, { description: "Plus de détails" }, ana.id).text).toBeNull();
    expect(updated(issue.id, { priority: 2, dueDate: "2026-12-24" }, ana.id).text).toBeNull();
    expect(updated(issue.id, { statusId: status("todo").id }, ana.id).text).toBeNull();
    expect(updated(issue.id, { assigneeId: null }, ana.id).text).toBeNull();
    // The other fields of the envelope are still there.
    expect(updated(issue.id, { title: "Accueil" }, ana.id)).toMatchObject({ text: null, project: { key: "WEB" }, url: LINK });
  });

  it("les attributions : à quelqu'un, à soi, retirée", () => {
    const { ana, bob, issue } = setup();
    expect(updated(issue.id, { assigneeId: bob.id }, ana.id).text).toBe(`👤 Ana Rossi a attribué WEB-1 · Page d'accueil à Bob Meier\n${LINK}`);
    expect(updated(issue.id, { assigneeId: null }, ana.id).text).toBe(`👤 Ana Rossi a retiré Bob Meier de WEB-1 · Page d'accueil\n${LINK}`);
    expect(updated(issue.id, { assigneeId: bob.id }, bob.id).text).toBe(`👤 Bob Meier a pris WEB-1 · Page d'accueil\n${LINK}`);
  });

  it("statut et attribution changés ensemble : un seul message", () => {
    const { ana, bob, status, issue } = setup();
    expect(updated(issue.id, { statusId: status("active").id, assigneeId: bob.id }, ana.id).text).toBe(`▶️ Ana Rossi a passé WEB-1 · Page d'accueil de « À faire » à « En cours »\nAttribué à Bob Meier.\n${LINK}`);
  });

  it("un ticket créé, sous-ticket et attribué", () => {
    const { ana, bob, project, issue } = setup();
    const sub = store.createIssue(project.id, { title: "Bandeau", parentId: issue.id, assigneeId: bob.id }, ana.id);
    expect(suiteMessage("issue.created", { project: { id: project.id, key: project.key, name: project.name }, issue: sub }, ana.id).text).toBe(
      "🆕 Ana Rossi a créé WEB-2 · Bandeau (sous-ticket de WEB-1)\nAttribué à Bob Meier.\nhttps://tickup.test/p/WEB?issue=WEB-2",
    );
    // Assigned to oneself: no need to say it.
    const mine = store.createIssue(project.id, { title: "Logo", assigneeId: ana.id }, ana.id);
    expect(suiteMessage("issue.created", { issue: mine }, ana.id).text).toBe("🆕 Ana Rossi a créé WEB-3 · Logo\nhttps://tickup.test/p/WEB?issue=WEB-3");
  });

  it("un commentaire : son début, sur une ligne, et le projet retrouvé par le ticket", () => {
    const { bob, issue } = setup();
    const c = store.addComment(issue.id, bob.id, "**Fait.**\n\nLa maquette est   prête.");
    const m = suiteMessage("issue.commented", { issue: { id: issue.id, ref: issue.ref, title: issue.title }, comment: c, author: { id: bob.id, name: bob.name } }, bob.id);
    expect(m.project?.key).toBe("WEB");
    expect(m.text).toBe(`💬 Bob Meier a commenté WEB-1 · Page d'accueil\n« Fait. La maquette est prête. »\n${LINK}`);
    expect(excerpt("a".repeat(400))).toHaveLength(280);
    expect(excerpt("a".repeat(400)).endsWith("…")).toBe(true);
  });

  it("un ticket ou un projet supprimé : pas de lien qui mènerait nulle part", () => {
    const { ana, project, issue } = setup();
    store.deleteIssue(issue.id);
    expect(suiteMessage("issue.deleted", { issue }, ana.id)).toMatchObject({ url: null, text: "🗑️ Ana Rossi a supprimé WEB-1 · Page d'accueil", project: { key: "WEB" } });
    store.deleteProject(project.id);
    expect(suiteMessage("project.deleted", { project }, ana.id)).toMatchObject({ url: null, text: "🗑️ Ana Rossi a supprimé le projet Site web (WEB)", project: { id: project.id, key: "WEB", name: "Site web" } });
  });

  it("un projet créé ; un projet modifié ne dit rien", () => {
    const { ana, project } = setup();
    expect(suiteMessage("project.created", { project }, ana.id)).toMatchObject({ url: "https://tickup.test/p/WEB", text: "📁 Ana Rossi a créé le projet Site web (WEB)\nhttps://tickup.test/p/WEB" });
    expect(suiteMessage("project.updated", { project }, ana.id)).toMatchObject({ text: null, project: { key: "WEB" } });
  });

  it("sans APP_URL, ni lien ni ligne vide", () => {
    const { ana, status, issue } = setup();
    delete process.env.APP_URL;
    const m = updated(issue.id, { statusId: status("done").id }, ana.id);
    expect(m).toMatchObject({ appUrl: null, url: null, text: "✅ Ana Rossi a terminé WEB-1 · Page d'accueil", project: { url: null } });
  });
});

describe("envoi", () => {
  const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);

  it("rien ne part sans SUITE_WEBHOOK_URL", () => {
    const { ana, issue } = setup();
    emit({ type: "refresh" }, "issue.created", { issue }, ana.id);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("part en JSON, avec le jeton", () => {
    const { ana, status, issue } = setup();
    process.env.SUITE_WEBHOOK_URL = "https://lamio.test/api/hooks/tickup";
    process.env.SUITE_WEBHOOK_TOKEN = "jeton-partage";
    fetchMock.mockResolvedValue(new Response("{}"));
    const cur = store.getIssue(issue.id)!;
    const done = store.updateIssue(issue.id, { statusId: status("done").id })!;
    emit({ type: "refresh" }, "issue.updated", { issue: done, changed: ["statusId"], previous: { statusId: cur.statusId } }, ana.id);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://lamio.test/api/hooks/tickup");
    expect(init.headers).toMatchObject({ Authorization: "Bearer jeton-partage", "Content-Type": "application/json" });
    expect(sent()).toMatchObject({ event: "issue.updated", project: { key: "WEB" }, text: `✅ Ana Rossi a terminé WEB-1 · Page d'accueil\n${LINK}` });
  });

  it("Lamio éteint : TickUp continue, sans attendre ni échouer", async () => {
    const { ana, issue } = setup();
    process.env.SUITE_WEBHOOK_URL = "http://127.0.0.1:9/";
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(() => emit({ type: "refresh" }, "issue.created", { issue }, ana.id)).not.toThrow();
    fetchMock.mockImplementation(() => {
      throw new TypeError("Invalid URL");
    });
    expect(() => emit({ type: "refresh" }, "issue.created", { issue }, ana.id)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("une phrase impossible à écrire n'empêche pas l'envoi de l'événement brut", () => {
    const { ana, issue } = setup();
    process.env.SUITE_WEBHOOK_URL = "https://lamio.test/api/hooks/tickup";
    fetchMock.mockResolvedValue(new Response("{}"));
    // A status id SQLite cannot even read.
    expect(() => emit({ type: "refresh" }, "issue.updated", { issue: { ...issue, statusId: {} }, changed: ["statusId"], previous: {} }, ana.id)).not.toThrow();
    expect(sent()).toMatchObject({ event: "issue.updated", text: null, project: null });
  });
});

describe("synchroniser", () => {
  it("envoie tous les projets et rapporte la réponse", async () => {
    const { ana } = setup();
    store.createProject({ key: "OLD", name: "Ancien", template: "general", leadId: ana.id });
    store.updateProject(store.getProject("OLD")!.id, { archived: true });
    process.env.SUITE_WEBHOOK_URL = "https://lamio.test/api/hooks/tickup";
    fetchMock.mockResolvedValue(Response.json({ ok: true, message: "1 canal créé" }));
    expect(await syncSuite(ana.id)).toEqual({ ok: true, status: 200, message: "1 canal créé" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toMatchObject({ event: "projects.sync", actor: { name: "Ana Rossi" }, text: null });
    expect(body.data.projects).toEqual([
      { id: expect.any(String), key: "WEB", name: "Site web", archived: false, url: "https://tickup.test/p/WEB" },
      { id: expect.any(String), key: "OLD", name: "Ancien", archived: true, url: "https://tickup.test/p/OLD" },
    ]);
  });

  it("dit ce qui ne va pas", async () => {
    const { ana } = setup();
    expect(await syncSuite(ana.id)).toMatchObject({ ok: false, error: expect.stringContaining("SUITE_WEBHOOK_URL") });
    process.env.SUITE_WEBHOOK_URL = "https://lamio.test/api/hooks/tickup";
    fetchMock.mockResolvedValueOnce(Response.json({ error: "Jeton refusé" }, { status: 401 }));
    expect(await syncSuite(ana.id)).toEqual({ ok: false, error: "L'outil d'en face a répondu 401 : Jeton refusé" });
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await syncSuite(ana.id)).toMatchObject({ ok: false, error: expect.stringContaining("ne répond pas") });
  });
});
